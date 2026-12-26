import test from "node:test";
import assert from "node:assert/strict";
import {
  aggregatorSourceForUrl,
  backfillUpdateSql,
  candidateMatchesStored,
  nativeUrlForCandidate,
  planBackfillForCard,
  sqlLiteral,
  type StoredSaleRow,
} from "./native-url-backfill";
import type { FreeLaneRawSale, FreeLaneSource } from "./free-lane-ebay";

const CARDTRACK_URL = "https://cardtrack.com/pokemon/card/pop-series-5/espeon-16";
const HOSHINO_URL = "https://hoshino.com/card/pop5-16/2007-pop-series-5-espeon-gold-star-rare-16";

function stored(overrides: Partial<StoredSaleRow> = {}): StoredSaleRow {
  return {
    itemId: "ebay:pop5-16:2026-12-01:PSA-9:850000",
    cardId: "pop5-16",
    marketplace: "ebay",
    gradeScope: "PSA-9",
    priceCents: 850000,
    soldAt: "2026-12-01",
    certNumber: "179068951",
    url: CARDTRACK_URL,
    ...overrides,
  };
}

function candidate(overrides: Partial<FreeLaneRawSale> = {}): FreeLaneRawSale {
  return {
    itemId: "123456789012",
    title: "Espeon Gold Star 16/17 POP Series 5 PSA 9",
    priceCents: 850000,
    soldAt: "2026-12-01T00:00:00.000Z",
    venue: "eBay",
    grader: "PSA",
    grade: "9",
    conditionRaw: null,
    certNumber: "179068951",
    saleType: null,
    sourceUrl: CARDTRACK_URL,
    ...overrides,
  };
}

function parsedBy(source: FreeLaneSource, rows: FreeLaneRawSale[]): Map<FreeLaneSource, FreeLaneRawSale[]> {
  return new Map([[source, rows]]);
}

test("aggregatorSourceForUrl maps each citation host to its parser, and nothing else", () => {
  assert.equal(aggregatorSourceForUrl(CARDTRACK_URL), "cardtrack");
  assert.equal(aggregatorSourceForUrl(HOSHINO_URL), "hoshino");
  assert.equal(aggregatorSourceForUrl("https://app.tcgparty.com/card/pokemon-pop5-16-17"), "tcgparty");
  assert.equal(aggregatorSourceForUrl("https://www.gempirecards.com/sold?card=umbreon-skyridge-holo-h30-psa-6"), "gempire");
  assert.equal(aggregatorSourceForUrl("https://www.psacard.com/cardfacts/non-sports-cards/2003-nintendo-pokemon-skyridge/umbreon-holo-h30/682751"), "psa-apr");
  assert.equal(aggregatorSourceForUrl("https://pokedealfinder.uk/cards/skyridge/h30-umbreon-h30/?market=US"), "pokedealfinder");
  assert.equal(aggregatorSourceForUrl("https://tcgx.gg/product/335180/pokemon-skyridge-ho-oh"), "tcgx");
  // No parser for these — they can never produce a native link from their own page.
  assert.equal(aggregatorSourceForUrl("https://slabspy.com/card/123"), null);
  assert.equal(aggregatorSourceForUrl("https://www.ebay.com/itm/123456789012"), null);
  assert.equal(aggregatorSourceForUrl("https://www.pricecharting.com/offers/pokemon-pop-series-5-espeon-gold-star-16"), null);
  assert.equal(aggregatorSourceForUrl(null), null);
  assert.equal(aggregatorSourceForUrl("not a url"), null);
});

test("nativeUrlForCandidate: an eBay row with a numeric id links direct with ?nordt=true", () => {
  assert.equal(nativeUrlForCandidate(candidate()), "https://www.ebay.com/itm/123456789012?nordt=true");
  // No native id on the page (Hoshino-style) — nothing to link to.
  assert.equal(nativeUrlForCandidate(candidate({ itemId: null })), null);
  // A non-eBay venue never gets an eBay link, even with a numeric id.
  assert.equal(nativeUrlForCandidate(candidate({ venue: "Fanatics Collect" })), null);
  assert.equal(nativeUrlForCandidate(candidate({ venue: "Goldin" })), null);
  // A non-numeric id is not an eBay item id.
  assert.equal(nativeUrlForCandidate(candidate({ itemId: "fanatics:abc" })), null);
});

test("nativeUrlForCandidate: a Fanatics row with its native lot link returns the lot URL; a cert link never counts", () => {
  assert.equal(
    nativeUrlForCandidate(
      candidate({
        itemId: null,
        venue: "Fanatics Collect",
        nativeHref: "https://www.fanaticscollect.com/weekly/7345b186/2003-pokemon-skyridge-umbreon",
      }),
    ),
    "https://www.fanaticscollect.com/weekly/7345b186/2003-pokemon-skyridge-umbreon",
  );
  // A PSA cert link on an Alt row is a cert page, not the sale.
  assert.equal(
    nativeUrlForCandidate(
      candidate({ itemId: null, venue: "Alt Auction", nativeHref: "https://www.psacard.com/cert/62989456" }),
    ),
    null,
  );
  // A lot link from the wrong venue never counts either.
  assert.equal(
    nativeUrlForCandidate(
      candidate({
        itemId: null,
        venue: "Goldin",
        nativeHref: "https://www.fanaticscollect.com/weekly/7345b186/2003-pokemon-skyridge-umbreon",
      }),
    ),
    null,
  );
});

test("candidateMatchesStored: grade scope, sold day and price must all agree; a cert on both sides must agree", () => {
  assert.equal(candidateMatchesStored(candidate(), stored()), true);
  assert.equal(candidateMatchesStored(candidate({ grade: "8" }), stored()), false);
  assert.equal(candidateMatchesStored(candidate({ grader: "CGC" }), stored()), false);
  assert.equal(candidateMatchesStored(candidate({ soldAt: "2026-12-02T00:00:00.000Z" }), stored()), false);
  assert.equal(candidateMatchesStored(candidate({ priceCents: 850001 }), stored()), false);
  assert.equal(candidateMatchesStored(candidate({ certNumber: "99999999" }), stored()), false);
  // A cert on only one side does not block the match — the other fields decide.
  assert.equal(candidateMatchesStored(candidate({ certNumber: null }), stored()), true);
  assert.equal(candidateMatchesStored(candidate(), stored({ certNumber: null })), true);
  // A qualified grade is a different series: PSA-9 (OC) never matches PSA-9.
  assert.equal(candidateMatchesStored(candidate({ grade: "9 (OC)" }), stored()), false);
  assert.equal(candidateMatchesStored(candidate({ grade: "9" }), stored({ gradeScope: "PSA-9 (OC)" })), false);
  // Raw rows match on the raw scope.
  assert.equal(
    candidateMatchesStored(
      candidate({ grader: null, grade: null, conditionRaw: "NM", certNumber: null }),
      stored({ gradeScope: "raw", certNumber: null }),
    ),
    true,
  );
  // A non-eBay row matches its own venue, never another's.
  assert.equal(candidateMatchesStored(candidate({ venue: "Fanatics Collect" }), stored()), false);
  assert.equal(
    candidateMatchesStored(
      candidate({ venue: "Fanatics Collect", itemId: null, certNumber: null }),
      stored({ marketplace: "fanatics", certNumber: null }),
    ),
    true,
  );
  assert.equal(candidateMatchesStored(candidate(), stored({ marketplace: "fanatics" })), false);
});

test("planBackfillForCard: a unique match rewrites the url to the native sale link", () => {
  const plan = planBackfillForCard([stored()], parsedBy("cardtrack", [candidate()]));
  assert.equal(plan.updates.length, 1);
  assert.equal(plan.updates[0]?.itemId, "ebay:pop5-16:2026-12-01:PSA-9:850000");
  assert.equal(plan.updates[0]?.toUrl, "https://www.ebay.com/itm/123456789012?nordt=true");
  assert.equal(plan.updates[0]?.fromUrl, CARDTRACK_URL);
  assert.equal(plan.skipped.length, 0);
});

test("planBackfillForCard: two matching sales is ambiguous — the row stays aggregator-linked", () => {
  const plan = planBackfillForCard(
    [stored()],
    parsedBy("cardtrack", [candidate(), candidate({ itemId: "999999999999", certNumber: null })]),
  );
  assert.equal(plan.updates.length, 0);
  assert.equal(plan.skipped.length, 1);
  assert.equal(plan.skipped[0]?.reason, "ambiguous");
});

test("planBackfillForCard: a cert on the page disambiguates two same-day same-price sales", () => {
  const plan = planBackfillForCard(
    [stored()],
    parsedBy("cardtrack", [
      candidate({ itemId: "111111111111", certNumber: "00000001" }),
      candidate({ itemId: "123456789012", certNumber: "179068951" }),
    ]),
  );
  assert.equal(plan.updates.length, 1);
  assert.equal(plan.updates[0]?.toUrl, "https://www.ebay.com/itm/123456789012?nordt=true");
});

test("planBackfillForCard: a Hoshino-style match with no native id keeps the aggregator citation", () => {
  const plan = planBackfillForCard(
    [stored({ url: HOSHINO_URL })],
    parsedBy("hoshino", [candidate({ itemId: null, sourceUrl: HOSHINO_URL })]),
  );
  assert.equal(plan.updates.length, 0);
  assert.equal(plan.skipped[0]?.reason, "no-native-link");
});

test("planBackfillForCard: a Fanatics row matches its own venue and gets its native lot link", () => {
  const plan = planBackfillForCard(
    [stored({
      itemId: "fanatics:ecard3-H30:2026-11-30:PSA-9:930000",
      marketplace: "fanatics",
      soldAt: "2026-11-30",
      priceCents: 930000,
      certNumber: null,
    })],
    parsedBy("cardtrack", [
      candidate({
        itemId: null,
        venue: "Fanatics Collect",
        soldAt: "2026-11-30T00:00:00.000Z",
        priceCents: 930000,
        certNumber: null,
        nativeHref: "https://www.fanaticscollect.com/weekly/7345b186/2003-pokemon-skyridge-umbreon",
      }),
    ]),
  );
  assert.equal(plan.updates.length, 1);
  assert.equal(
    plan.updates[0]?.toUrl,
    "https://www.fanaticscollect.com/weekly/7345b186/2003-pokemon-skyridge-umbreon",
  );
});

test("planBackfillForCard: a walled page is page-unavailable, never no-match", () => {
  const plan = planBackfillForCard([stored()], new Map(), new Set(["cardtrack"]));
  assert.equal(plan.updates.length, 0);
  assert.equal(plan.skipped[0]?.reason, "page-unavailable");
});

test("planBackfillForCard: already-direct, unparsable, and unmatched rows are skipped with their reason", () => {
  const plan = planBackfillForCard(
    [
      stored({ itemId: "direct-1", url: "https://www.ebay.com/itm/123456789012" }),
      stored({ itemId: "fanatics-1", marketplace: "fanatics", url: "https://www.fanaticscollect.com/item/1" }),
      stored({ itemId: "slabspy-1", url: "https://slabspy.com/card/123" }),
      stored({ itemId: "tcgplayer-1", marketplace: "tcgplayer", url: CARDTRACK_URL }),
      stored({ itemId: "nomatch-1", soldAt: "2026-12-02" }),
    ],
    parsedBy("cardtrack", [candidate()]),
  );
  assert.equal(plan.updates.length, 0);
  assert.deepEqual(
    plan.skipped.map((skip) => `${skip.itemId}:${skip.reason}`),
    [
      "direct-1:already-direct",
      "fanatics-1:already-direct",
      "slabspy-1:no-parser",
      "tcgplayer-1:no-match",
      "nomatch-1:no-match",
    ],
  );
});

test("backfillUpdateSql emits one UPDATE per rewrite, keyed on item_id, with literals escaped", () => {
  const sql = backfillUpdateSql({
    updates: [{ itemId: "ebay:pop5-16:2026-12-01:PSA-9:850000", cardId: "pop5-16", fromUrl: CARDTRACK_URL, toUrl: "https://www.ebay.com/itm/123456789012?nordt=true" }],
    skipped: [{ itemId: "x", cardId: "pop5-16", reason: "no-match" }],
  });
  assert.match(sql, /UPDATE price_sales SET url = 'https:\/\/www\.ebay\.com\/itm\/123456789012\?nordt=true' WHERE item_id = 'ebay:pop5-16:2026-12-01:PSA-9:850000';/);
  assert.match(sql, /1 row\(s\) rewritten, 1 row\(s\) left aggregator-linked/);
  assert.equal(sqlLiteral("o'clock"), "'o''clock'");
});
