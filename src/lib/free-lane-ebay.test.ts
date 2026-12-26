import test from "node:test";
import assert from "node:assert/strict";
import {
  __resetFreeLaneWalls,
  cardTrackUrl,
  ebaySoldUrl,
  fetchFreeLaneSeries,
  freeLaneUrlForSource,
  hoshinoUrl,
  normalizeFreeLaneRow,
  parseCardTrackTable,
  parseEbaySoldPage,
  parseGempireJson,
  parseGempirePage,
  parseGempireTable,
  parseGradeCell,
  parseHoshinoTable,
  parsePokeDealFinderTable,
  parsePsaAprTable,
  parseSoldDate,
  parseTcgxLastSold,
  parseUsdCents,
  pokeDealFinderUrl,
  rowMatchesGrade,
  tcgPartyUrl,
  venueToSource,
  type FreeLaneRawSale,
} from "./free-lane-ebay";
import { ingestFreeLaneSalesForCard } from "./sales-ingest";
import type { CanonicalSale } from "./sales-adapters";
import type { PublicCard } from "./types";

function card(overrides: Partial<PublicCard> = {}): PublicCard {
  return {
    id: "pop5-16",
    name: "Espeon ☆",
    supertype: "Pokémon",
    subtypes: [],
    hp: "70",
    types: [],
    setId: "pop5",
    setName: "POP Series 5",
    setCode: "pop5",
    series: "POP",
    number: "16",
    printedTotal: 17,
    rarity: "Rare Holo Star",
    artist: "Masakazu Fukuda",
    dex: null,
    regulation: "",
    small: "",
    large: "",
    attacks: [],
    standard: "",
    expanded: "",
    releaseDate: "2007-03-01",
    symbol: "",
    language: "en",
    ...overrides,
  } as PublicCard;
}

function rawSale(overrides: Partial<FreeLaneRawSale> = {}): FreeLaneRawSale {
  return {
    itemId: null,
    title: "Espeon Gold Star PSA 9",
    priceCents: 100_000,
    soldAt: "2026-12-01T00:00:00.000Z",
    venue: "eBay",
    grader: "PSA",
    grade: "9",
    conditionRaw: null,
    certNumber: null,
    saleType: null,
    sourceUrl: "https://cardtrack.com/pokemon/card/pop-series-5/espeon-16",
    ...overrides,
  };
}

test("parseUsdCents takes the $ figure and drops other currencies", () => {
  assert.equal(parseUsdCents("$1,200.50"), 120050);
  assert.equal(parseUsdCents("¥470,000 · $2,976"), 297600);
  assert.equal(parseUsdCents("£125.50"), null);
  assert.equal(parseUsdCents("€50"), null);
  assert.equal(parseUsdCents("$0"), null);
  assert.equal(parseUsdCents("—"), null);
});

test("parseSoldDate reads ISO, US, and long dates", () => {
  assert.equal(parseSoldDate("2026-12-01"), "2026-12-01T00:00:00.000Z");
  assert.equal(parseSoldDate("Dec 1, 2026"), "2026-12-01T00:00:00.000Z");
  assert.equal(parseSoldDate("05/18/2026"), "2026-05-18T00:00:00.000Z");
  assert.equal(parseSoldDate("1 Dec 2026"), "2026-12-01T00:00:00.000Z");
  assert.equal(parseSoldDate("not a date"), null);
});

test("parseGradeCell reads graded, raw, and PSA-APR bare grades", () => {
  assert.deepEqual(parseGradeCell("PSA 9"), { grader: "PSA", grade: "9", conditionRaw: null });
  assert.deepEqual(parseGradeCell("BGS 9.5"), { grader: "BGS", grade: "9.5", conditionRaw: null });
  assert.deepEqual(parseGradeCell("CGC 10"), { grader: "CGC", grade: "10", conditionRaw: null });
  assert.deepEqual(parseGradeCell("Raw LP"), { grader: null, grade: null, conditionRaw: "LP" });
  assert.deepEqual(parseGradeCell("Raw Not stated · NM price"), { grader: null, grade: null, conditionRaw: "NM" });
  assert.deepEqual(parseGradeCell("8", "PSA"), { grader: "PSA", grade: "8", conditionRaw: null });
  assert.equal(parseGradeCell("Auth"), null);
  assert.equal(parseGradeCell("—"), null);
});

test("rowMatchesGrade never blends grades or substitutes graders", () => {
  const psa9 = rawSale();
  assert.equal(rowMatchesGrade(psa9, { company: "PSA", grade: "9" }), true);
  assert.equal(rowMatchesGrade(psa9, { company: "PSA", grade: "8" }), false);
  assert.equal(rowMatchesGrade(psa9, { company: "BGS", grade: "9" }), false);
  assert.equal(rowMatchesGrade(psa9, null), false);
  assert.equal(rowMatchesGrade(rawSale({ grader: null, grade: null, conditionRaw: "NM" }), null), true);
  assert.equal(rowMatchesGrade(rawSale({ grader: null, grade: null, conditionRaw: "NM" }), { company: "PSA", grade: "9" }), false);
  // "9.0" and "9" are the same grade.
  assert.equal(rowMatchesGrade(rawSale({ grade: "9.0" }), { company: "PSA", grade: "9" }), true);
});

const CARDTRACK_HTML = `<table>
<tr><th>Item sold</th><th>Grade</th><th>Venue</th><th>Date</th><th>Certificate</th><th>Price</th></tr>
<tr><td><a href="https://www.ebay.com/itm/123456789012">Espeon Gold Star 16/17 POP Series 5 PSA 9</a></td><td>PSA 9</td><td>eBay</td><td>2026-12-01</td><td>179068951</td><td>$8,500</td></tr>
<tr><td>Espeon gold Star 16/17 excellent</td><td>Raw LP</td><td>eBay</td><td>2026-10-21</td><td>—</td><td>$6,262</td></tr>
<tr><td>Espeon Gold Star lot of 2 PSA 9</td><td>PSA 9</td><td>eBay</td><td>2026-10-20</td><td>—</td><td>$15,000</td></tr>
<tr><td>Espeon Gold Star PSA 8 Fanatics lot</td><td>PSA 8</td><td>Fanatics Collect</td><td>2026-10-19</td><td>—</td><td>$5,000</td></tr>
</table>`;

test("CardTrack table: graded row keeps cert + native eBay id, other grades are not this series", () => {
  const rows = parseCardTrackTable(CARDTRACK_HTML, "https://cardtrack.com/pokemon/card/pop-series-5/espeon-16");
  assert.equal(rows.length, 4);
  const psa9 = rows.map((row) => normalizeFreeLaneRow(row, card(), { company: "PSA", grade: "9" })).filter((sale): sale is CanonicalSale => sale !== null);
  assert.equal(psa9.length, 2); // the PSA 9 eBay row + the lot row (flagged, funnel drops it)
  assert.equal(psa9[0]?.itemId, "123456789012");
  assert.equal(psa9[0]?.certNumber, "179068951");
  assert.equal(psa9[0]?.allInPriceCents, 850000);
  assert.equal(psa9[0]?.source, "ebay");
  assert.equal(psa9[0]?.provenance, "collector");
  assert.equal(psa9[0]?.soldAt, "2026-12-01T00:00:00.000Z");
  // The lot row is flagged junk — kept with its flag so the funnel drops it, never stored as a comp.
  assert.deepEqual(psa9[1]?.flags, ["lot"]);
  // The raw row and the PSA 8 Fanatics row are not PSA 9 sales.
  const raw = rows.map((row) => normalizeFreeLaneRow(row, card(), null)).filter((sale): sale is CanonicalSale => sale !== null);
  assert.equal(raw.length, 1);
  assert.equal(raw[0]?.conditionRaw, "LP");
  assert.equal(raw[0]?.isGraded, false);
});

test("normalizeFreeLaneRow: an eBay row with a native item id links to the sale, not the aggregator page (Dan Dec 25 ~11:52pm)", () => {
  const rows = parseCardTrackTable(CARDTRACK_HTML, "https://cardtrack.com/pokemon/card/pop-series-5/espeon-16");
  const psa9 = rows.map((row) => normalizeFreeLaneRow(row, card(), { company: "PSA", grade: "9" })).filter((sale): sale is CanonicalSale => sale !== null);
  assert.equal(psa9.length, 2);
  // The eBay row carries its /itm/ id — the stored link is the sale
  // itself; the funnel adds ?nordt=true at store time.
  assert.equal(psa9[0]?.sourceUrl, "https://www.ebay.com/itm/123456789012");
  assert.equal(psa9[0]?.source, "ebay");
});

test("normalizeFreeLaneRow: a row with no native id keeps the aggregator page as its citation", () => {
  const rows = parseHoshinoTable(HOSHINO_HTML, "https://hoshino.com/card/pop5-16/");
  const psa9 = rows.map((row) => normalizeFreeLaneRow(row, card(), { company: "PSA", grade: "9" })).filter((sale): sale is CanonicalSale => sale !== null);
  assert.equal(psa9.length, 2);
  // Hoshino publishes no item id — the eBay row keeps the Hoshino
  // page as its citation; never invent a URL.
  assert.equal(psa9[0]?.sourceUrl, "https://hoshino.com/card/pop5-16/");
  assert.equal(psa9[0]?.source, "ebay");
  // The Alt row keeps its page too.
  assert.equal(psa9[1]?.sourceUrl, "https://hoshino.com/card/pop5-16/");
});

const CARDTRACK_THUMB_HTML = `<table>
<tr><th>Item sold</th><th>Grade</th><th>Venue</th><th>Date</th><th>Certificate</th><th>Price</th></tr>
<tr><td></td><td><a href="https://www.ebay.co.uk/itm/117566775528?nordt=true">2003 POKEMON SKYRIDGE #H30 UMBREON-HOLO PSA 9</a></td><td>PSA 9</td><td>eBay</td><td>2026-12-21</td><td>—</td><td>$ 7,881</td></tr>
<tr><td></td><td><a href="https://www.fanaticscollect.com/weekly/7345b186/2003-pokemon-skyridge-umbreon">2003 Pokemon Skyridge Holo Umbreon #H30 PSA 9</a></td><td>PSA 9</td><td>Fanatics</td><td>2026-11-30</td><td>—</td><td>$ 9,300</td></tr>
<tr><td></td><td><a href="https://www.psacard.com/cert/62989456">2003 Pokémon Skyridge Umbreon H30/H144 PSA 9</a></td><td>PSA 9</td><td>Alt Auction</td><td>2026-12-10</td><td>62989456</td><td>$ 8,040</td></tr>
</table>`;

test("CardTrack table: the Dec 26 thumbnail column shifts every field by one — eBay id, Fanatics lot, Alt cert all read right", () => {
  const rows = parseCardTrackTable(CARDTRACK_THUMB_HTML, "https://cardtrack.com/pokemon/card/skyridge/umbreon-h30/psa-9");
  assert.equal(rows.length, 3);
  assert.equal(rows[0]?.itemId, "117566775528");
  assert.equal(rows[0]?.venue, "eBay");
  assert.equal(rows[0]?.priceCents, 788100);
  assert.equal(rows[0]?.soldAt, "2026-12-21T00:00:00.000Z");
  assert.equal(rows[0]?.certNumber, null);
  // The Fanatics row links its native lot, not an eBay id.
  assert.equal(rows[1]?.itemId, null);
  assert.equal(rows[1]?.nativeHref, "https://www.fanaticscollect.com/weekly/7345b186/2003-pokemon-skyridge-umbreon");
  assert.equal(rows[1]?.venue, "Fanatics");
  assert.equal(rows[1]?.priceCents, 930000);
  // The Alt row's link is a PSA cert page — a cert, not the sale.
  assert.equal(rows[2]?.certNumber, "62989456");
  assert.equal(rows[2]?.nativeHref, null);
  assert.equal(rows[2]?.venue, "Alt Auction");
  // Normalize: the eBay row links the sale, the Fanatics row links its lot, the Alt row keeps the page.
  const sales = rows.map((row) => normalizeFreeLaneRow(row, card(), { company: "PSA", grade: "9" })).filter((sale): sale is CanonicalSale => sale !== null);
  assert.equal(sales.length, 3);
  assert.equal(sales[0]?.sourceUrl, "https://www.ebay.com/itm/117566775528");
  assert.equal(sales[1]?.sourceUrl, "https://www.fanaticscollect.com/weekly/7345b186/2003-pokemon-skyridge-umbreon");
  assert.equal(sales[2]?.sourceUrl, "https://cardtrack.com/pokemon/card/skyridge/umbreon-h30/psa-9");
});

const GEMPIRE_JSON = `<script>
window.__data = {"asset_id":"2daeb49c","date":"2026-12-02","price":3000,"auction_house":"eBay","auction_type":"BEST_OFFER","url":"https://www.ebay.com/itm/307313043434","grading_company":"PSA","grade_num":"6","set_name":"Skyridge","card_name":"Umbreon"};
window.__other = {"asset_id":"2daeb49c","date":"2026-12-07","price":3000,"auction_house":"eBay","auction_type":"BUY_IT_NOW","url":"https://www.ebay.com/itm/287783357122","grading_company":"PSA","grade_num":"6"};
window.__bad = {"asset_id":"2daeb49c","date":"2026-12-07","price":oops,"auction_house":"eBay"};
window.__fanatics = {"asset_id":"2daeb49c","date":"2026-11-30","price":9300,"auction_house":"Fanatics","auction_type":"AUCTION","url":"https://www.fanaticscollect.com/weekly/7345b186/2003-pokemon-skyridge-umbreon","grading_company":"PSA","grade_num":"9"};
window.__dup = {"asset_id":"2daeb49c","date":"2026-11-29","price":4200,"auction_house":"eBay","auction_type":"AUCTION","url":"https://www.ebay.com/itm/999999999999","grading_company":"BGS","grade_num":"9.5"};
</script>`;

test("Gempire JSON history: flat records parse with their native links; malformed records are skipped", () => {
  const rows = parseGempireJson(GEMPIRE_JSON, "https://www.gempirecards.com/sold?card=umbreon-skyridge-holo-h30-psa-6");
  assert.equal(rows.length, 4);
  assert.equal(rows[0]?.itemId, "307313043434");
  assert.equal(rows[0]?.priceCents, 300000);
  assert.equal(rows[0]?.soldAt, "2026-12-02T00:00:00.000Z");
  assert.equal(rows[0]?.saleType, "best_offer_accepted");
  assert.equal(rows[1]?.itemId, "287783357122");
  assert.equal(rows[1]?.saleType, null);
  // The Fanatics record links its native lot, not an eBay id.
  assert.equal(rows[2]?.itemId, null);
  assert.equal(rows[2]?.nativeHref, "https://www.fanaticscollect.com/weekly/7345b186/2003-pokemon-skyridge-umbreon");
  assert.equal(rows[2]?.venue, "Fanatics");
  assert.equal(rows[3]?.itemId, "999999999999");
});

test("Gempire page: the JSON history is authoritative — the link-less static table adds nothing it lacks", () => {
  const html = GEMPIRE_HTML + GEMPIRE_JSON;
  const rows = parseGempirePage(html, "https://www.gempirecards.com/sold", { company: "BGS", grade: "9.5" });
  // The table's Nov 29 $4,200 BGS 9.5 row is the JSON record with its
  // native eBay id; the table itself contributes no extra rows.
  assert.equal(rows.length, 4);
  const nov29 = rows.filter((row) => row.priceCents === 420000);
  assert.equal(nov29.length, 1);
  assert.equal(nov29[0]?.itemId, "999999999999");
});

test("Gempire page: a ?card= page with no JSON yields nothing — the table mixes grades and cannot be stamped with one", () => {
  const rows = parseGempirePage(GEMPIRE_HTML, "https://www.gempirecards.com/sold?card=umbreon-skyridge-holo-h30-psa-6", null);
  assert.equal(rows.length, 0);
});

const POKEDEAL_HTML = `<table>
<tr><th>Date</th><th>Variant</th><th>Format</th><th>Market</th><th>Price</th></tr>
<tr><td>25 Dec 2026</td><td>PSA 10</td><td>BIN</td><td>US</td><td>$99.99</td></tr>
<tr><td>24 Dec 2026</td><td>Raw · Near Mint/Mint</td><td>BIN</td><td>UK</td><td>£125.50</td></tr>
<tr><td>23 Dec 2026</td><td>CGC 10</td><td>Auction</td><td>US</td><td>$44.95</td></tr>
</table>`;

test("PokeDealFinder table: USD rows keep, GBP rows drop (never converted)", () => {
  const rows = parsePokeDealFinderTable(POKEDEAL_HTML, "https://pokedealfinder.uk/cards/pop-series-5/1617-espeon-star/");
  assert.equal(rows.length, 3);
  const psa10 = rows.map((row) => normalizeFreeLaneRow(row, card(), { company: "PSA", grade: "10" })).filter((sale): sale is CanonicalSale => sale !== null);
  assert.equal(psa10.length, 1);
  assert.equal(psa10[0]?.allInPriceCents, 9999);
  assert.equal(psa10[0]?.saleType, null); // BIN, not an auction
  const raw = rows.map((row) => normalizeFreeLaneRow(row, card(), null)).filter((sale): sale is CanonicalSale => sale !== null);
  assert.equal(raw.length, 0); // the only raw row is GBP — dropped, never converted
  const cgc10 = rows.map((row) => normalizeFreeLaneRow(row, card(), { company: "CGC", grade: "10" })).filter((sale): sale is CanonicalSale => sale !== null);
  assert.equal(cgc10.length, 1);
  assert.equal(cgc10[0]?.saleType, "AUCTION");
});

const HOSHINO_HTML = `<table>
<tr><th>Sold</th><th>Venue</th><th>Region</th><th>Grade</th><th>Price</th></tr>
<tr><td>2026-12-07</td><td>Fanatics Collect</td><td>North America</td><td>PSA 4</td><td>$156</td></tr>
<tr><td>2026-11-09</td><td>eBay</td><td>Japan</td><td>PSA 9</td><td>¥470,000 · $2,976</td></tr>
<tr><td>2026-11-12</td><td>Alt</td><td>North America</td><td>PSA 9</td><td>$1,680</td></tr>
</table>`;

test("Hoshino table: $ figure wins over yen, Alt rows store as source alt (slice 3c wires the mapping)", () => {
  const rows = parseHoshinoTable(HOSHINO_HTML, "https://hoshino.com/card/pop5-16/");
  assert.equal(rows.length, 3);
  const psa9 = rows.map((row) => normalizeFreeLaneRow(row, card(), { company: "PSA", grade: "9" })).filter((sale): sale is CanonicalSale => sale !== null);
  assert.equal(psa9.length, 2); // the eBay ¥+$ row and the Alt row (slice 3b added "alt" to SaleSource; slice 3c maps the venue)
  assert.equal(psa9[0]?.allInPriceCents, 297600);
  assert.equal(psa9[0]?.source, "ebay");
  assert.equal(psa9[1]?.source, "alt");
  assert.equal(psa9[1]?.allInPriceCents, 168000);
});

test("Hoshino table: Fanatics venue maps to the fanatics source", () => {
  const rows = parseHoshinoTable(HOSHINO_HTML, "https://hoshino.com/card/pop5-16/");
  const psa4 = rows.map((row) => normalizeFreeLaneRow(row, card(), { company: "PSA", grade: "4" })).filter((sale): sale is CanonicalSale => sale !== null);
  assert.equal(psa4.length, 1);
  assert.equal(psa4[0]?.source, "fanatics");
  assert.equal(psa4[0]?.allInPriceCents, 15600);
});

const GEMPIRE_HTML = `<table>
<tr><th>Date</th><th>Sold On</th><th>Type</th><th>Price</th></tr>
<tr><td>Nov 29, 2026</td><td>eBay</td><td>Auction</td><td>$4,200</td></tr>
<tr><td>Jun 1, 2026</td><td>eBay</td><td>Best Offer</td><td>$4,000</td></tr>
<tr><td>Dec 31, 2025</td><td>eBay</td><td>Best Offer</td><td><s>$1,088</s> Unpaid</td></tr>
<tr><td>Feb 26, 2025</td><td>eBay</td><td>Auction</td><td><s>$178</s> Relisted</td></tr>
</table>`;

test("Gempire table: Best Offer lands at the accepted price; Unpaid/Relisted drop", () => {
  const rows = parseGempireTable(GEMPIRE_HTML, "https://www.gempirecards.com/sold", { company: "BGS", grade: "9.5" });
  assert.equal(rows.length, 2);
  const sales = rows.map((row) => normalizeFreeLaneRow(row, card(), { company: "BGS", grade: "9.5" })).filter((sale): sale is CanonicalSale => sale !== null);
  assert.equal(sales.length, 2);
  assert.equal(sales[0]?.saleType, "AUCTION");
  assert.equal(sales[0]?.allInPriceCents, 420000);
  // Best Offer: the $4,000 IS the accepted price, never a list price.
  assert.equal(sales[1]?.saleType, "best_offer_accepted");
  assert.equal(sales[1]?.allInPriceCents, 400000);
});

const TCGX_TEXT = `Last Sold Sold Median Range – Sales 8 Sep 29 – Nov 26
- Listing November 26, 2026 $3,371.12 Near Mint
- Best Accepted Offer November 13, 2026 $2,225.00 Near Mint
- Listing October 26, 2026 $1,097.49 Near Mint`;

test("TCGX last-sold list: Best Accepted Offer is the accepted price; venue-less rows are not attributed", () => {
  const rows = parseTcgxLastSold(TCGX_TEXT, "https://tcgx.gg/product/335180/pokemon-skyridge-ho-oh");
  assert.equal(rows.length, 3);
  assert.equal(rows[1]?.saleType, "best_offer_accepted");
  assert.equal(rows[1]?.priceCents, 222500);
  assert.equal(rows[1]?.soldAt, "2026-11-13T00:00:00.000Z");
  // No per-row venue on TCGX (eBay + TCGplayer mixed) — normalize drops rather than guessing eBay.
  const sales = rows.map((row) => normalizeFreeLaneRow(row, card(), null)).filter((sale): sale is CanonicalSale => sale !== null);
  assert.equal(sales.length, 0);
});

const PSA_APR_HTML = `<table>
<tr><th>Date</th><th>Price</th><th>Grade</th><th>Lot #</th><th>Auction House</th><th>Auction/Seller</th><th>Type</th><th>Cert</th></tr>
<tr><td>05/18/2026</td><td>$445</td><td>8</td><td>406912271934</td><td>eBay</td><td>arizona_tcg</td><td>Auction</td><td>75320597</td></tr>
<tr><td>01/26/2026</td><td>$4,051</td><td>10</td><td>287077597535</td><td>eBay</td><td>zandgemporium</td><td>Auction</td><td>23215344</td></tr>
<tr><td>09/08/2025</td><td>$5,100</td><td>Auth</td><td>388910305775</td><td>eBay</td><td>pokecolor_official</td><td>Auction</td><td>46591275</td></tr>
</table>`;

test("PSA APR table: eBay lot # is the native id, cert published, Auth dropped", () => {
  const rows = parsePsaAprTable(PSA_APR_HTML, "https://www.psacard.com/cardfacts/non-sports-cards/2000-nintendo-pokemon-neo-genesis-1st-edition/typhlosion-holo-18/656727");
  assert.equal(rows.length, 2);
  const psa8 = rows.map((row) => normalizeFreeLaneRow(row, card(), { company: "PSA", grade: "8" })).filter((sale): sale is CanonicalSale => sale !== null);
  assert.equal(psa8.length, 1);
  assert.equal(psa8[0]?.itemId, "406912271934");
  assert.equal(psa8[0]?.certNumber, "75320597");
  assert.equal(psa8[0]?.allInPriceCents, 44500);
  assert.equal(psa8[0]?.saleType, "AUCTION");
  assert.equal(psa8[0]?.source, "ebay");
});

const EBAY_HTML = `<div>
<a href="https://www.ebay.com/itm/900150131958">Espeon Gold Star PSA 9 POP Series 5</a>
<span>$8,600.00</span><span>Sold Dec 14, 2026</span>
<a href="https://www.ebay.com/itm/900150131959">Espeon Gold Star PSA 9 lot of 2</a>
<span>$15,000.00</span><span>Sold Dec 13, 2026</span>
</div>`;

test("eBay sold page: item id, price, and sold date parse; grade comes from the title", () => {
  const rows = parseEbaySoldPage(EBAY_HTML, "https://www.ebay.com/sch/i.html?_nkw=test&LH_Sold=1");
  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.itemId, "900150131958");
  assert.equal(rows[0]?.priceCents, 860000);
  assert.equal(rows[0]?.soldAt, "2026-12-14T00:00:00.000Z");
  assert.equal(rows[0]?.grader, "PSA");
  assert.equal(rows[0]?.grade, "9");
  const sales = rows.map((row) => normalizeFreeLaneRow(row, card(), { company: "PSA", grade: "9" })).filter((sale): sale is CanonicalSale => sale !== null);
  assert.equal(sales.length, 2);
  assert.deepEqual(sales[1]?.flags, ["lot"]);
});

test("derived item ids are stable per (source, card, date, scope, price)", () => {
  const sale = normalizeFreeLaneRow(rawSale({ itemId: null, venue: "eBay" }), card(), { company: "PSA", grade: "9" });
  assert.equal(sale?.itemId, "ebay:pop5-16:2026-12-01:PSA-9:100000");
});

test("URL builders address the verified aggregator pages", () => {
  assert.equal(cardTrackUrl(card()), "https://cardtrack.com/pokemon/card/pop-series-5/espeon-16");
  assert.equal(hoshinoUrl(card()), "https://hoshino.com/card/pop5-16/");
  assert.equal(tcgPartyUrl(card()), "https://app.tcgparty.com/card/pokemon-pop5-16-17");
  assert.equal(pokeDealFinderUrl(card()), "https://pokedealfinder.uk/cards/pop-series-5/1617-espeon/");
  assert.ok(ebaySoldUrl(card(), "normal", { company: "PSA", grade: "9" }).includes("LH_Sold=1"));
  // TCGX / PSA APR have parsers but no URL builder — the catalog carries no site-internal id.
  assert.equal(freeLaneUrlForSource("tcgx", card(), "normal", { company: "PSA", grade: "9" }), null);
  assert.equal(freeLaneUrlForSource("psa-apr", card(), "normal", { company: "PSA", grade: "9" }), null);
});

test("fetchFreeLaneSeries walks lanes in order and stops once the limit is met", async () => {
  __resetFreeLaneWalls();
  const seen: string[] = [];
  const result = await fetchFreeLaneSeries(card(), "normal", { company: "PSA", grade: "9" }, {
    delayMs: 0,
    limit: 2,
    fetchPage: async (url) => {
      seen.push(url);
      if (url.includes("cardtrack.com")) return { ok: true, status: 200, text: async () => CARDTRACK_HTML };
      return { ok: false, status: 404, text: async () => "" };
    },
  });
  assert.equal(result.sales.length, 2);
  assert.equal(result.walled, false);
  assert.equal(seen.length, 1); // stopped after CardTrack filled the limit
  assert.equal(result.perSource[0]?.source, "cardtrack");
  assert.equal(result.perSource[0]?.kept, 2);
});

test("fetchFreeLaneSeries degrades on a wall: logs it, backs off, moves to the next lane", async () => {
  __resetFreeLaneWalls();
  const seen: string[] = [];
  const fetchPage = async (url: string) => {
    seen.push(url);
    if (url.includes("cardtrack.com")) return { ok: false, status: 429, text: async () => "" };
    if (url.includes("pokedealfinder.uk")) return { ok: true, status: 200, text: async () => POKEDEAL_HTML };
    return { ok: false, status: 404, text: async () => "" };
  };
  const first = await fetchFreeLaneSeries(card(), "normal", { company: "PSA", grade: "10" }, { delayMs: 0, fetchPage });
  assert.equal(first.walled, true);
  assert.equal(first.perSource[0]?.walled, true);
  assert.equal(first.sales.length, 1); // the PokeDealFinder PSA 10 row
  // Second call right after: the walled lane is still cooling down — skipped, never hammered.
  const second = await fetchFreeLaneSeries(card(), "normal", { company: "PSA", grade: "10" }, { delayMs: 0, fetchPage });
  assert.equal(second.perSource[0]?.skippedWalled, true);
  assert.equal(seen.filter((url) => url.includes("cardtrack.com")).length, 1);
});

test("ingestFreeLaneSalesForCard funnels through the store with provenance collector", async () => {
  __resetFreeLaneWalls();
  const stored: CanonicalSale[] = [];
  const counts = await ingestFreeLaneSalesForCard(card(), "normal", { company: "PSA", grade: "9" }, {
    freeLaneDeps: {
      delayMs: 0,
      fetchPage: async (url) => {
        if (url.includes("cardtrack.com")) return { ok: true, status: 200, text: async () => CARDTRACK_HTML };
        return { ok: false, status: 404, text: async () => "" };
      },
    },
    certDeps: { delayMs: 0, fetchPage: async () => ({ ok: false, status: 0, text: async () => "" }) },
    store: (async (_key: string, _scope: string, _cardId: string, sales: CanonicalSale[]) => {
      // Stub replicates the funnel's flag drop: flagged rows never store.
      const storable = sales.filter((sale: CanonicalSale) => sale.flags.length === 0);
      stored.push(...storable);
      return { stored: storable.length, dropped: sales.length - storable.length, perSource: { ebay: storable.length } };
    }) as never,
  });
  assert.equal(counts.stored, 1); // the PSA 9 row stores; the flagged lot row drops
  assert.equal(counts.dropped, 1);
  assert.equal(counts.configured, true);
  assert.equal(counts.walled, false);
  assert.ok(stored.every((sale) => sale.provenance === "collector"));
});

test("venueToSource maps Alt to the alt SaleSource (slice 3b added it; slice 3c wires the mapping)", () => {
  assert.equal(venueToSource("Alt"), "alt");
  assert.equal(venueToSource("alt.xyz"), "alt");
  assert.equal(venueToSource("ALT"), "alt");
  assert.equal(venueToSource("eBay"), "ebay");
  assert.equal(venueToSource("Fanatics Collect"), "fanatics");
  assert.equal(venueToSource("Goldin"), "goldin");
  assert.equal(venueToSource("Heritage"), "heritage");
  // TCGplayer has no funnel source — its rows still drop, never guessed into another venue.
  assert.equal(venueToSource("TCGplayer"), null);
  assert.equal(venueToSource("Somewhere Else"), null);
  assert.equal(venueToSource(null), null);
});

test("Alt-venue rows store as source alt, not dropped (Hoshino Alt row)", () => {
  const altRow = rawSale({ venue: "Alt", title: "Espeon Gold Star PSA 9" });
  const sale = normalizeFreeLaneRow(altRow, card(), { company: "PSA", grade: "9" });
  assert.ok(sale);
  assert.equal(sale?.source, "alt");
  assert.equal(sale?.allInPriceCents, 100_000);
});
