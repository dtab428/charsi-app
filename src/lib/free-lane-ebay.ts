import { buildSoldQuery, type SoldGrade } from "./soldcomps";
import { gradeScope } from "./grade-scope";
import { junkFlagsForTitle, type CanonicalSale, type SaleSource } from "./sales-adapters";
import { backoffMsFor, isWalledStatus, sleep, SOURCE_TOLERANCE, type CollectorSource } from "./collector-rules";
import { searchCardName } from "./links";
import type { PublicCard } from "./types";

/**
 * Free-lane eBay sold adapter (slice 2 of the sales-data engine,
 * Dan Dec 25 ~6:03pm — eliminate manual scraping, Cardboard
 * Terminal approach). $0, no quota: it reads PUBLIC sold-listing
 * pages and the free aggregator pages the manual seeds already came
 * from — CardTrack, PokeDealFinder, Gempire, TCGX, PSA CardFacts
 * APR, plus Hoshino and TCGParty, which supplied most of the Espeon
 * Gold Star seed — and eBay's own public sold-search page as the
 * last-resort lane. No eBay API, no SoldComps credit, no key.
 *
 * This is the SHARED fetch-series function: the 15-minute sales
 * poll calls it on its 95 free ticks, and the on-demand slice that
 * follows calls the same function when a user views/searches a
 * card. One fetch function, one funnel (storeCanonicalSales), not
 * one system per trigger.
 *
 * Rules, all load-bearing:
 * - Grade-scope-only matching: a series is one (print, grader,
 *   grade). A row naming another grade or grader is not this
 *   series' sale — it is skipped, never stored, never substituted.
 * - Accepted best offers land at the ACCEPTED price, never the list
 *   price. Every source below publishes the price the sale cleared
 *   at (Gempire's "Best Offer" row, TCGX's "Best Accepted Offer"
 *   line); that figure is the all-in price.
 * - USD only. A row priced in GBP/EUR/JPY with no USD figure is
 *   dropped, never converted by guess — same rule as the Heritage
 *   adapter. Hoshino prints "¥470,000 · $2,976": the $ figure is
 *   the price.
 * - Junk is flagged with the shared junkFlagsForTitle and left for
 *   the funnel to drop, exactly like house rows. Unpaid / relisted
 *   rows (Gempire strikes them through) are dropped at parse.
 * - A sale is attributed to a source only when the page says where
 *   it cleared. Rows with no attributable venue (TCGX mixes eBay +
 *   TCGplayer with no per-row venue) are dropped, never guessed
 *   into the eBay lane. Alt-venue rows store as source "alt" —
 *   slice 3b added "alt" to SaleSource, so the slice-2 note that
 *   Alt had no funnel source is stale; the one-line gap was the
 *   venue mapping below, fixed in slice 3c.
 * - Dedupe identity: the marketplace-native id when the page
 *   publishes one (eBay /itm/ id, PSA APR lot # on an eBay sale),
 *   else a derived id `<venue>:<cardId>:<date>:<scope>:<price>`
 *   — the same derived-id convention the manual seeds used, so a
 *   later collector finding the same sale under its real id may
 *   land a second row for it (the seeds carry the same caveat).
 * - Graceful degradation (§34.1): a 429/403 walls that source —
 *   back off, log it in the run result, resume next run, NEVER
 *   hammer. A 404/empty page is a miss, not an error. eBay is the
 *   strictest lane: it is tried LAST, once per series fetch at
 *   most, with the longest delay and backoff.
 *
 * URL builders are best-effort slugs. CardTrack / PokeDealFinder /
 * Hoshino / TCGParty / Gempire pages are addressed by slug, and a
 * slug that misses (404, or a page with no sales table) degrades to
 * the next lane. TCGX and PSA CardFacts APR pages are addressed by
 * a site-internal numeric id the catalog does not carry, so they
 * have parsers but no URL builder — they are reachable when a URL
 * is supplied (later link-fed slice), not from a card alone.
 */

export type FreeLaneSource =
  | "cardtrack"
  | "pokedealfinder"
  | "hoshino"
  | "tcgparty"
  | "gempire"
  | "tcgx"
  | "psa-apr"
  | "ebay";

/** The lanes, in try order: aggregators first (polite, structured), eBay's own sold page last (strictest). */
export const FREE_LANE_SOURCES: readonly FreeLaneSource[] = [
  "cardtrack",
  "pokedealfinder",
  "hoshino",
  "tcgparty",
  "gempire",
  "ebay",
];

/** TCGX / PSA APR have parsers but no URL builder (site-internal numeric id) — not tried from a card alone. */
export const FREE_LANE_URL_LESS_SOURCES: readonly FreeLaneSource[] = ["tcgx", "psa-apr"];

/** How many kept sales stop the lane walk — a full page of one aggregator is usually enough for one series. */
export const FREE_LANE_LIMIT = 10;

function freeLaneTolerance(source: FreeLaneSource): { delayMs: number; backoffMs: number } {
  const tolerance = SOURCE_TOLERANCE[source as CollectorSource];
  return { delayMs: tolerance.delayMsBetweenCalls, backoffMs: tolerance.backoffMsOnWall };
}

/** Pure: a URL slug — deburred, lowercased, hyphenated. */
export function slugify(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
}

/** Pure: the card's number without a leading zero ("091" -> "91") — aggregator slugs use the plain number. */
export function plainNumber(card: PublicCard): string {
  return card.number.replace(/^0+/, "") || card.number;
}

/** Pure: the card-name slug aggregator pages use — the ★/☆ is dropped, not spelled out ("Espeon ☆" -> "espeon", as CardTrack's URL shows). searchCardName spells it "Gold Star" for keyword search; slugs do not. */
export function aggregatorNameSlug(card: PublicCard): string {
  return slugify(card.name.replace(/[★☆]/g, ""));
}

/** Pure: CardTrack card page — https://cardtrack.com/pokemon/card/pop-series-5/espeon-16 (verified Dec 25). */
export function cardTrackUrl(card: PublicCard): string {
  return `https://cardtrack.com/pokemon/card/${slugify(card.setName)}/${aggregatorNameSlug(card)}-${plainNumber(card)}`;
}

/** Pure: PokeDealFinder card page — https://pokedealfinder.uk/cards/pokemon-go/031078-mewtwo-vstar/ (verified Dec 25). */
export function pokeDealFinderUrl(card: PublicCard): string {
  const digits = card.printedTotal ? `${card.number}${card.printedTotal}` : card.number;
  return `https://pokedealfinder.uk/cards/${slugify(card.setName)}/${digits}-${aggregatorNameSlug(card)}/`;
}

/** Pure: Hoshino card page — https://hoshino.com/card/pop5-16/... (the seed's URL; the id slug is the catalog id). */
export function hoshinoUrl(card: PublicCard): string {
  return `https://hoshino.com/card/${card.id}/`;
}

/** Pure: TCGParty card page — https://app.tcgparty.com/card/pokemon-pop5-16-17 (the seed's URL). */
export function tcgPartyUrl(card: PublicCard): string {
  const total = card.printedTotal ? `-${card.printedTotal}` : "";
  return `https://app.tcgparty.com/card/pokemon-${card.setId}-${card.number}${total}`;
}

/** Pure: Gempire sold-history page, addressed by card + grade query params (no asset_id — that id is site-internal; without it the page may not resolve, and then this lane degrades). */
export function gempireUrl(card: PublicCard, grade: SoldGrade): string {
  const url = new URL("https://www.gempirecards.com/sold");
  url.searchParams.set("open", "history");
  if (grade) {
    url.searchParams.set("company", grade.company.trim().toUpperCase());
    url.searchParams.set("grade", grade.grade.trim());
  }
  url.searchParams.set("card_name", searchCardName(card));
  url.searchParams.set("set_name", card.setName);
  url.searchParams.set("card_number", plainNumber(card));
  url.searchParams.set("tcg", "pokemon");
  return url.toString();
}

/** Pure: eBay's public sold-search page for one print + grade — the last-resort lane, never the first. */
export function ebaySoldUrl(card: PublicCard, printSlug: string | null, grade: SoldGrade): string {
  const url = new URL("https://www.ebay.com/sch/i.html");
  url.searchParams.set("_nkw", buildSoldQuery(card, printSlug, grade));
  url.searchParams.set("LH_Sold", "1");
  url.searchParams.set("LH_Complete", "1");
  return url.toString();
}

/** Pure: the page URL for one free-lane source, or null when the source cannot be addressed from a card alone. */
export function freeLaneUrlForSource(source: FreeLaneSource, card: PublicCard, printSlug: string | null, grade: SoldGrade): string | null {
  switch (source) {
    case "cardtrack":
      return cardTrackUrl(card);
    case "pokedealfinder":
      return pokeDealFinderUrl(card);
    case "hoshino":
      return hoshinoUrl(card);
    case "tcgparty":
      return tcgPartyUrl(card);
    case "gempire":
      return gempireUrl(card, grade);
    case "ebay":
      return ebaySoldUrl(card, printSlug, grade);
    case "tcgx":
    case "psa-apr":
      return null;
  }
}

/** One parsed row off a public sold page, before grade matching and normalization. */
export type FreeLaneRawSale = {
  /** Marketplace-native id when the page publishes one (eBay item id, PSA APR lot #); null when derived later. */
  itemId: string | null;
  title: string;
  /** USD cents. Null when the row carries no USD price. */
  priceCents: number | null;
  /** ISO date/time, or null when the page gave no usable date. */
  soldAt: string | null;
  /** Where the sale cleared, as the page states it: "ebay" | "fanatics" | "goldin" | "heritage" | null (unattributed). */
  venue: string | null;
  grader: string | null;
  grade: string | null;
  /** Raw condition label (NM/LP/MP/HP/DMG) when the row is ungraded and the page states one. */
  conditionRaw: string | null;
  certNumber: string | null;
  saleType: string | null;
  /**
   * The native venue link when the page publishes one that is NOT an
   * eBay /itm/ id — a Fanatics / Goldin / Heritage lot URL on the
   * row's item cell (CardTrack) or in the page's data (Gempire).
   * eBay rows carry the id in itemId instead. Null when the page
   * publishes no native link: the aggregator page stays the citation.
   */
  nativeHref?: string | null;
  /** The page this row came from — kept as the sale's link when no native link exists. */
  sourceUrl: string;
};

/** Pure: USD cents from a price cell, or null. Takes the $ figure when a cell carries two currencies ("¥470,000 · $2,976"); any other currency alone is dropped, never converted. */
export function parseUsdCents(text: string): number | null {
  const dollar = /\$\s*([\d,]+(?:\.\d{1,2})?)/.exec(text);
  if (!dollar?.[1]) return null;
  const value = Number.parseFloat(dollar[1].replace(/,/g, ""));
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(value * 100);
}

/** Pure: an ISO date from a date cell — "2026-12-01", "Dec 1, 2026", "1 Dec 2026", "05/18/2026", "Nov 29, 2026". Null when unparseable. */
export function parseSoldDate(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}T00:00:00.000Z`;
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString();
}

/** Pure: normalize a raw condition word to NM/LP/MP/HP/DMG, or null when the page states none. */
export function normalizeCondition(text: string): string | null {
  const lower = text.toLowerCase();
  if (/\bnear mint\b/.test(lower)) return "NM";
  if (/\blightly played\b/.test(lower)) return "LP";
  if (/\bmoderately played\b/.test(lower)) return "MP";
  if (/\bheavily played\b/.test(lower)) return "HP";
  if (/\bdamaged\b|\bdmg\b/.test(lower)) return "DMG";
  if (/\bNM\b/.test(text)) return "NM";
  if (/\bLP\b/.test(text)) return "LP";
  if (/\bMP\b/.test(text)) return "MP";
  if (/\bHP\b/.test(text)) return "HP";
  return null;
}

const GRADERS = ["PSA", "BGS", "CGC", "SGC", "TAG"] as const;

/**
 * Pure: grader + grade + raw condition from a grade cell — "PSA 9",
 * "PSA 9.5", "BGS 9", "CGC 10", "Raw LP", "Raw", "NM", "9" (a bare
 * number under a PSA-headed table). Returns null when the cell names
 * no grade at all. A bare number is only a grade when the caller
 * says which grader the table belongs to (PSA APR is PSA-only).
 */
export function parseGradeCell(text: string, defaultGrader: string | null = null): { grader: string | null; grade: string | null; conditionRaw: string | null } | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed === "—" || trimmed === "-") return null;
  const graded = new RegExp(`\\b(${GRADERS.join("|")})\\s+(\\d{1,2}(?:\\.5)?)\\b`, "i").exec(trimmed);
  if (graded) {
    return { grader: (graded[1] ?? "").toUpperCase(), grade: graded[2] ?? null, conditionRaw: null };
  }
  if (/^\s*raw\b/i.test(trimmed)) {
    return { grader: null, grade: null, conditionRaw: normalizeCondition(trimmed) };
  }
  const bare = /^(\d{1,2}(?:\.5)?)$/.exec(trimmed);
  if (bare && defaultGrader) {
    return { grader: defaultGrader.toUpperCase(), grade: bare[1] ?? null, conditionRaw: null };
  }
  const condition = normalizeCondition(trimmed);
  if (condition) return { grader: null, grade: null, conditionRaw: condition };
  return null;
}

/** Pure: normalize a grade for comparison — "9.0" reads as "9", "8.5" stays "8.5". */
export function normalizeFreeGrade(grade: string): string {
  const parsed = Number.parseFloat(grade.trim());
  if (!Number.isFinite(parsed)) return grade.trim();
  return String(parsed);
}

/**
 * Pure: does this parsed row belong to the requested series?
 * Graded: grader AND grade must both match exactly — never blend
 * grades, never substitute graders. Raw: the row must be ungraded.
 * A row whose grade cannot be read is not this series' sale.
 */
export function rowMatchesGrade(row: FreeLaneRawSale, grade: SoldGrade): boolean {
  if (!grade) return row.grader == null && row.grade == null;
  if (row.grader == null || row.grade == null) return false;
  return row.grader.toUpperCase() === grade.company.trim().toUpperCase() && normalizeFreeGrade(row.grade) === normalizeFreeGrade(grade.grade);
}

/** A table cell: its visible text plus the first link it carries (an eBay /itm/ link is the native item id). */
export type TableCell = { text: string; href: string | null };
export type TableRow = TableCell[];

/** Pure: strip tags + decode the entities pages actually use. */
export function stripHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Pure: the data rows of every <table> in a page, as text cells.
 * Header rows (a <th>, or a first cell naming a column) are skipped
 * by the parsers that need them to be; this returns them too and
 * lets each parser decide. Rows with no text at all are dropped.
 */
export function extractTableRows(html: string): TableRow[] {
  const rows: TableRow[] = [];
  const rowMatches = html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi);
  for (const rowMatch of rowMatches) {
    const body = rowMatch[1] ?? "";
    const cells: TableCell[] = [];
    const cellMatches = body.matchAll(/<(?:td|th)[^>]*>([\s\S]*?)<\/(?:td|th)>/gi);
    for (const cellMatch of cellMatches) {
      const inner = cellMatch[1] ?? "";
      const href = /href\s*=\s*"([^"]+)"/i.exec(inner)?.[1] ?? null;
      cells.push({ text: stripHtml(inner), href });
    }
    if (cells.length > 0 && cells.some((cell) => cell.text.length > 0)) rows.push(cells);
  }
  return rows;
}

/** Pure: an eBay item id from a link — /itm/123456789012 — or null. */
export function ebayItemIdFromHref(href: string | null): string | null {
  if (!href) return null;
  return /\/itm\/(\d{8,})/.exec(href)?.[1] ?? null;
}

/**
 * Pure: the native venue link for a row whose item cell links out —
 * a Fanatics / Goldin / Heritage lot URL — or null. The href must
 * belong to the row's own venue: a PSA cert link (psacard.com/cert)
 * on an Alt row is a cert page, not the sale, and never counts.
 * eBay is excluded here on purpose: eBay rows carry the id in
 * itemId and the /itm/ URL is built from it, which also normalizes
 * ebay.co.uk links onto ebay.com.
 */
export function nativeHrefForVenue(venue: string | null, href: string | null): string | null {
  if (!venue || !href) return null;
  const lower = venue.toLowerCase();
  let host: string;
  try {
    host = new URL(href).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (lower.includes("fanatics") && host.endsWith("fanaticscollect.com")) return href;
  if (lower.includes("goldin") && host.endsWith("goldin.co")) return href;
  if (lower.includes("heritage") && (host.endsWith("heritageauctions.com") || host.endsWith("ha.com"))) return href;
  return null;
}

/** Pure: a venue word to the SaleSource it maps to, or null when the funnel has no such source (TCGplayer). Slice 3b added "alt" to SaleSource, so Alt-venue rows (Hoshino, CardTrack) store as "alt" — the slice-2 claim that Alt had no funnel source was stale against current main, and this mapping is the one-line gap it left. */
export function venueToSource(venue: string | null): SaleSource | null {
  if (!venue) return null;
  const lower = venue.toLowerCase();
  if (lower.includes("ebay")) return "ebay";
  if (lower.includes("fanatics")) return "fanatics";
  if (lower.includes("goldin")) return "goldin";
  if (lower.includes("heritage")) return "heritage";
  if (lower.includes("alt")) return "alt";
  return null;
}

function cellText(row: TableRow, index: number): string {
  return row[index]?.text ?? "";
}

/** Pure: is this row a table header? A header names its columns ("Item sold", "Date", "Price", ...). */
function isHeaderRow(row: TableRow): boolean {
  const joined = row.map((cell) => cell.text.toLowerCase()).join(" | ");
  return /\b(item sold|date|price|grade|venue|certificate|type|sold on|market|variant|format)\b/.test(joined) && row.some((cell) => /^(date|price|grade|venue|item sold|type|market|variant|format|certificate|sold on)$/i.test(cell.text.trim()));
}

/**
 * Pure: CardTrack's recent-sales table — columns Item sold | Grade |
 * Venue | Date | Certificate | Price (verified Dec 25 on the
 * Espeon ☆ page). The item cell may link to the eBay listing, which
 * is the native item id when present; a Fanatics / Goldin /
 * Heritage item cell links to the native lot instead. Dec 26 the
 * page grew a leading thumbnail column (7 cells, the first empty),
 * so the parser shifts by one when it sees it and keeps the old
 * 6-cell layout working.
 */
export function parseCardTrackTable(html: string, sourceUrl: string): FreeLaneRawSale[] {
  const sales: FreeLaneRawSale[] = [];
  for (const row of extractTableRows(html)) {
    if (row.length < 6 || isHeaderRow(row)) continue;
    // A 7-cell row is the thumbnail layout: [thumb, item, grade,
    // venue, date, cert, price]. A 6-cell row is the old layout.
    const offset = row.length >= 7 && row[0]?.text.trim() === "" ? 1 : 0;
    const title = cellText(row, 0 + offset);
    const grade = parseGradeCell(cellText(row, 1 + offset));
    if (!grade) continue;
    const venue = cellText(row, 2 + offset) || null;
    const certText = cellText(row, 4 + offset);
    const certNumber = /^\d{5,}$/.test(certText.trim()) ? certText.trim() : null;
    const itemHref = row[0 + offset]?.href ?? null;
    sales.push({
      itemId: ebayItemIdFromHref(itemHref),
      title,
      priceCents: parseUsdCents(cellText(row, 5 + offset)),
      soldAt: parseSoldDate(cellText(row, 3 + offset)),
      venue,
      grader: grade.grader,
      grade: grade.grade,
      conditionRaw: grade.conditionRaw,
      certNumber,
      saleType: null,
      nativeHref: nativeHrefForVenue(venue, itemHref),
      sourceUrl,
    });
  }
  return sales;
}

/**
 * Pure: PokeDealFinder's recent-sales table — columns Date | Variant
 * | Format | Market | Price (verified Dec 25). Variant is "PSA 10"
 * or "Raw · Near Mint/Mint"; Market is US/UK (eBay US/UK). GBP rows
 * carry no USD figure and parse to a null price — dropped at
 * normalize, never converted.
 */
export function parsePokeDealFinderTable(html: string, sourceUrl: string): FreeLaneRawSale[] {
  const sales: FreeLaneRawSale[] = [];
  for (const row of extractTableRows(html)) {
    if (row.length < 5 || isHeaderRow(row)) continue;
    const variant = cellText(row, 1);
    const grade = parseGradeCell(variant);
    if (!grade) continue;
    const market = cellText(row, 3);
    const format = cellText(row, 2);
    sales.push({
      itemId: null,
      title: variant,
      priceCents: parseUsdCents(cellText(row, 4)),
      soldAt: parseSoldDate(cellText(row, 0)),
      venue: market.toUpperCase() === "UK" ? "eBay UK" : market.toUpperCase() === "US" ? "eBay US" : "eBay",
      grader: grade.grader,
      grade: grade.grade,
      conditionRaw: grade.conditionRaw,
      certNumber: null,
      saleType: /^auction$/i.test(format.trim()) ? "AUCTION" : null,
      sourceUrl,
    });
  }
  return sales;
}

/**
 * Pure: Hoshino's recent-sales table — columns Sold | Venue | Region
 * | Grade | Price (verified Dec 25; the Espeon seed's source).
 * Prices may carry two currencies ("¥470,000 · $2,976") — the $
 * figure is the price. Venue names the marketplace (eBay, Fanatics
 * Collect, Goldin, Alt, ...).
 */
export function parseHoshinoTable(html: string, sourceUrl: string): FreeLaneRawSale[] {
  const sales: FreeLaneRawSale[] = [];
  for (const row of extractTableRows(html)) {
    if (row.length < 5 || isHeaderRow(row)) continue;
    const grade = parseGradeCell(cellText(row, 3));
    if (!grade) continue;
    sales.push({
      itemId: null,
      title: cellText(row, 3),
      priceCents: parseUsdCents(cellText(row, 4)),
      soldAt: parseSoldDate(cellText(row, 0)),
      venue: cellText(row, 1) || null,
      grader: grade.grader,
      grade: grade.grade,
      conditionRaw: grade.conditionRaw,
      certNumber: null,
      saleType: null,
      sourceUrl,
    });
  }
  return sales;
}

/**
 * Pure: TCGParty's eBay sold-history table. The seed used its pages
 * but the table's column order was never captured, so this parser is
 * the generic shape — a row with a date, a grade token, and a USD
 * price, in any column order — and drops rows it cannot read rather
 * than guessing which column is which.
 */
export function parseTcgPartyTable(html: string, sourceUrl: string): FreeLaneRawSale[] {
  const sales: FreeLaneRawSale[] = [];
  for (const row of extractTableRows(html)) {
    if (row.length < 3 || isHeaderRow(row)) continue;
    const texts = row.map((cell) => cell.text);
    const dateText = texts.find((text) => parseSoldDate(text) != null) ?? null;
    const priceText = texts.find((text) => parseUsdCents(text) != null) ?? null;
    const gradeText = texts.find((text) => parseGradeCell(text) != null) ?? null;
    if (!dateText || !priceText || !gradeText) continue;
    const grade = parseGradeCell(gradeText);
    if (!grade) continue;
    const title = texts.filter((text) => text !== dateText && text !== priceText && text !== gradeText).join(" ").trim() || gradeText;
    sales.push({
      itemId: texts.map((_, i) => ebayItemIdFromHref(row[i]?.href ?? null)).find((id) => id != null) ?? null,
      title,
      priceCents: parseUsdCents(priceText),
      soldAt: parseSoldDate(dateText),
      venue: "eBay",
      grader: grade.grader,
      grade: grade.grade,
      conditionRaw: grade.conditionRaw,
      certNumber: null,
      saleType: null,
      sourceUrl,
    });
  }
  return sales;
}

/**
 * Pure: Gempire's sales-history table — columns Date | Sold On |
 * Type | Price (verified Dec 25). Type is Auction / Buy Now / Best
 * Offer — a Best Offer row's price IS the accepted price. Rows the
 * page marks Unpaid or Relisted (struck-through price) are not
 * sales and are dropped here, not stored. The page is for one
 * (company, grade), so the grade comes from the caller, not the
 * table.
 */
export function parseGempireTable(html: string, sourceUrl: string, grade: SoldGrade): FreeLaneRawSale[] {
  const sales: FreeLaneRawSale[] = [];
  for (const row of extractTableRows(html)) {
    if (row.length < 4 || isHeaderRow(row)) continue;
    const priceText = cellText(row, 3);
    if (/\bunpaid\b|\brelisted\b/i.test(priceText)) continue;
    const type = cellText(row, 2);
    sales.push({
      itemId: textsHref(row),
      title: `${grade ? `${grade.company.trim().toUpperCase()} ${grade.grade.trim()}` : "Raw"} sale`,
      priceCents: parseUsdCents(priceText),
      soldAt: parseSoldDate(cellText(row, 0)),
      venue: "eBay",
      grader: grade ? grade.company.trim().toUpperCase() : null,
      grade: grade ? grade.grade.trim() : null,
      conditionRaw: null,
      certNumber: null,
      saleType: /^auction$/i.test(type.trim()) ? "AUCTION" : /^best offer$/i.test(type.trim()) ? "best_offer_accepted" : null,
      sourceUrl,
    });
  }
  return sales;
}

function textsHref(row: TableRow): string | null {
  for (const cell of row) {
    const id = ebayItemIdFromHref(cell.href);
    if (id) return id;
  }
  return null;
}

/**
 * Pure: Gempire's embedded sale history — flat JSON records inside
 * the page's scripts, one per sale: {"asset_id": "...", "date":
 * "2026-12-02", "price": 3000, "auction_house": "eBay",
 * "auction_type": "BEST_OFFER", "url":
 * "https://www.ebay.com/itm/...", "grading_company": "PSA",
 * "grade_num": "6", ...}. The static table the old parser reads is
 * a recent window with no links at all; the JSON is the full history
 * and carries the native venue URL per sale. Only flat, well-formed
 * records parse — anything else is skipped, never guessed.
 */
export function parseGempireJson(html: string, sourceUrl: string): FreeLaneRawSale[] {
  const sales: FreeLaneRawSale[] = [];
  const seen = new Set<string>();
  const candidates = html.match(/\{[^{}]*"auction_house"\s*:\s*"[^"]*"[^{}]*\}/g) ?? [];
  for (const text of candidates) {
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(text) as Record<string, unknown>;
    } catch {
      continue;
    }
    const url = typeof record.url === "string" ? record.url : null;
    const date = typeof record.date === "string" ? record.date : null;
    const price = typeof record.price === "number" ? record.price : null;
    const house = typeof record.auction_house === "string" ? record.auction_house : null;
    const company = typeof record.grading_company === "string" ? record.grading_company : null;
    const gradeNum =
      typeof record.grade_num === "string" || typeof record.grade_num === "number" ? String(record.grade_num) : null;
    if (!date || price == null || price <= 0 || !house) continue;
    const priceCents = Math.round(price * 100);
    const key = `${date}|${priceCents}|${company ?? ""}|${gradeNum ?? ""}|${house}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const auctionType = typeof record.auction_type === "string" ? record.auction_type : "";
    sales.push({
      itemId: ebayItemIdFromHref(url),
      title: `${company ?? ""} ${gradeNum ?? ""} sale`.trim(),
      priceCents,
      soldAt: parseSoldDate(date),
      venue: house,
      grader: company?.toUpperCase() ?? null,
      grade: gradeNum,
      conditionRaw: null,
      certNumber: null,
      saleType: /^auction$/i.test(auctionType)
        ? "AUCTION"
        : /^best_offer$/i.test(auctionType)
          ? "best_offer_accepted"
          : null,
      nativeHref: nativeHrefForVenue(house, url),
      sourceUrl,
    });
  }
  return sales;
}

/**
 * Pure: a Gempire page — the embedded JSON history when the page
 * has one, else the static table. The JSON is authoritative: every
 * record carries its own grade and native venue URL, and it is the
 * page's full history. The static table is a recent window with no
 * links and NO grade column, so it is only usable on a per-grade
 * page (the ?company=&grade= form, grade read from the URL) — a
 * ?card= page mixes grades, and stamping one grade onto every row
 * would misattribute sales, so it yields nothing without JSON.
 */
export function parseGempirePage(html: string, sourceUrl: string, grade: SoldGrade): FreeLaneRawSale[] {
  const json = parseGempireJson(html, sourceUrl);
  if (json.length > 0) return json;
  let tableGrade: SoldGrade = grade;
  try {
    const params = new URL(sourceUrl).searchParams;
    const company = params.get("company");
    const gradeText = params.get("grade");
    if (company && gradeText) tableGrade = { company, grade: gradeText };
    else if (params.has("card")) return [];
  } catch {
    return [];
  }
  if (!tableGrade) return [];
  return parseGempireTable(html, sourceUrl, tableGrade);
}

/**
 * Pure: TCGX's "Last Sold" list — lines like "- Listing November
 * 26, 2026 $3,371.12 Near Mint" and "- Best Accepted Offer
 * November 13, 2026 $2,225.00 Near Mint" (verified Dec 25). The
 * accepted-offer figure is the accepted price. TCGX mixes eBay +
 * TCGplayer with no per-row venue, so rows come back venue-less
 * and normalize drops them rather than misattributing the venue.
 * The list carries conditions, not grades, so rows are raw-only.
 */
export function parseTcgxLastSold(html: string, sourceUrl: string): FreeLaneRawSale[] {
  const sales: FreeLaneRawSale[] = [];
  const text = stripHtml(html);
  const lineMatches = text.matchAll(/(Listing|Best Accepted Offer|Direct Sale)\s+([A-Z][a-z]+ \d{1,2}, \d{4})\s+\$([\d,]+(?:\.\d{1,2})?)(?:\s+(Near Mint|Lightly Played|Moderately Played|Heavily Played|Damaged))?/g);
  for (const match of lineMatches) {
    const kind = match[1] ?? "";
    const priceCents = parseUsdCents(`$${match[3] ?? ""}`);
    if (priceCents == null) continue;
    sales.push({
      itemId: null,
      title: `${kind} ${(match[4] ?? "").trim()}`.trim(),
      priceCents,
      soldAt: parseSoldDate(match[2] ?? ""),
      venue: null,
      grader: null,
      grade: null,
      conditionRaw: normalizeCondition(match[4] ?? ""),
      certNumber: null,
      saleType: kind === "Best Accepted Offer" ? "best_offer_accepted" : null,
      sourceUrl,
    });
  }
  return sales;
}

/**
 * Pure: PSA CardFacts' "Auction Prices Realized" table — columns
 * Date | Price | Grade | Lot # | Auction House | Auction/Seller |
 * Type | Cert (verified Dec 25). The table is PSA-only, so a bare
 * grade number is a PSA grade; "Auth" is not a numeric grade and
 * is dropped. On an eBay house row the Lot # IS the eBay item id,
 * and the Cert column publishes the cert number.
 */
export function parsePsaAprTable(html: string, sourceUrl: string): FreeLaneRawSale[] {
  const sales: FreeLaneRawSale[] = [];
  for (const row of extractTableRows(html)) {
    if (row.length < 8 || isHeaderRow(row)) continue;
    const gradeText = cellText(row, 2);
    if (/^auth$/i.test(gradeText.trim())) continue;
    const grade = parseGradeCell(gradeText, "PSA");
    if (!grade || !grade.grade) continue;
    const house = cellText(row, 4);
    const lot = cellText(row, 3);
    const certText = cellText(row, 7);
    sales.push({
      itemId: /ebay/i.test(house) && /^\d{8,}$/.test(lot.trim()) ? lot.trim() : null,
      title: `PSA ${grade.grade} sale`,
      priceCents: parseUsdCents(cellText(row, 1)),
      soldAt: parseSoldDate(cellText(row, 0)),
      venue: house || null,
      grader: "PSA",
      grade: grade.grade,
      conditionRaw: null,
      certNumber: /^\d{5,}$/.test(certText.trim()) ? certText.trim() : null,
      saleType: /^auction$/i.test(cellText(row, 6).trim()) ? "AUCTION" : null,
      sourceUrl,
    });
  }
  return sales;
}

/**
 * Pure: eBay's public sold-search page, best-effort. Each result
 * links /itm/<id> with a title, a $ price, and a "Sold <date>"
 * marker nearby; the grade is read from the title with the strict
 * "GRADER N[.5]" shape. Anything the page does not state plainly
 * is left null — a row with no price or no date is dropped at
 * normalize, never guessed.
 */
export function parseEbaySoldPage(html: string, sourceUrl: string): FreeLaneRawSale[] {
  const sales: FreeLaneRawSale[] = [];
  const linkMatches = [...html.matchAll(/<a[^>]*href="([^"]*\/itm\/(\d{8,})[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)];
  for (const match of linkMatches) {
    const href = match[1] ?? "";
    const itemId = match[2] ?? null;
    const title = stripHtml(match[3] ?? "") || stripHtml(/aria-label="([^"]+)"/i.exec(match[0] ?? "")?.[1] ?? "");
    if (!title || !itemId) continue;
    if (sales.some((sale) => sale.itemId === itemId)) continue;
    // The price + sold date live in the result card after the link.
    // Only the text AFTER the link is searched: the text before it
    // belongs to the previous result and would leak its price here.
    const after = html.slice((match.index ?? 0) + match[0].length, (match.index ?? 0) + match[0].length + 4000);
    const priceCents = parseUsdCents(after);
    const soldMatch = /Sold\s+([A-Z][a-z]{2,8} \d{1,2}, \d{4})/i.exec(after) ?? /([A-Z][a-z]{2,8} \d{1,2}, \d{4})\s*(?:·|\|)?\s*Sold/i.exec(after);
    const grade = new RegExp(`\\b(${GRADERS.join("|")})\\s+(\\d{1,2}(?:\\.5)?)\\b`, "i").exec(title);
    sales.push({
      itemId,
      title,
      priceCents,
      soldAt: soldMatch?.[1] ? parseSoldDate(soldMatch[1]) : null,
      venue: "eBay",
      grader: grade ? (grade[1] ?? "").toUpperCase() : null,
      grade: grade ? (grade[2] ?? null) : null,
      conditionRaw: grade ? null : normalizeCondition(title),
      certNumber: null,
      saleType: /\bbest offer\b/i.test(after) && /accepted/i.test(after) ? "best_offer_accepted" : null,
      sourceUrl,
    });
  }
  return sales;
}

/** Pure: parse one free-lane source's page — the parser per source. TCGX / PSA APR need a URL supplied; the card-addressed lanes use their URL builders. */
export function parseFreeLanePage(source: FreeLaneSource, html: string, sourceUrl: string, grade: SoldGrade): FreeLaneRawSale[] {
  switch (source) {
    case "cardtrack":
      return parseCardTrackTable(html, sourceUrl);
    case "pokedealfinder":
      return parsePokeDealFinderTable(html, sourceUrl);
    case "hoshino":
      return parseHoshinoTable(html, sourceUrl);
    case "tcgparty":
      return parseTcgPartyTable(html, sourceUrl);
    case "gempire":
      return parseGempirePage(html, sourceUrl, grade);
    case "tcgx":
      return parseTcgxLastSold(html, sourceUrl);
    case "psa-apr":
      return parsePsaAprTable(html, sourceUrl);
    case "ebay":
      return parseEbaySoldPage(html, sourceUrl);
  }
}

/**
 * Pure: one parsed free-lane row onto the canonical record, or null
 * when the row is not this series' sale — wrong grade/grader, no
 * USD price, no attributable venue (the funnel has no source for
 * it), or no identity to dedupe on. Junk is flagged with the shared
 * filter and left for the funnel to drop, exactly like house rows.
 * An accepted best offer lands at the accepted price — the price
 * the page published for the cleared sale, never a list price.
 * Provenance is 'collector': the funnel defaults to it, and this
 * sets it explicitly so the row is never mistaken for a seed.
 */
export function normalizeFreeLaneRow(
  row: FreeLaneRawSale,
  card: PublicCard,
  grade: SoldGrade,
): CanonicalSale | null {
  if (!rowMatchesGrade(row, grade)) return null;
  if (row.priceCents == null || row.priceCents <= 0) return null;
  const source = venueToSource(row.venue);
  if (!source) return null;
  const scope = gradeScope(grade);
  const datePart = row.soldAt ? row.soldAt.slice(0, 10) : "nodate";
  const dedupeId = row.itemId ?? `${source}:${card.id}:${datePart}:${scope}:${row.priceCents}`;
  const itemId = source === "ebay" && row.itemId && /^\d+$/.test(row.itemId) ? row.itemId : row.itemId ? `${source}:${row.itemId}` : dedupeId;
  // Native venue URL when the page published one (Dan Dec 25 ~11:52pm):
  // an eBay row carrying its /itm/ id links straight to the sale
  // itself instead of the aggregator page it was scraped from; a
  // Fanatics / Goldin / Heritage row carrying its native lot link
  // does the same. The funnel's priceSaleRowForCanonical runs
  // ebaySoldItemUrl over this, so ?nordt=true lands at store time;
  // the render helper covers it too. Rows with no native link keep
  // the aggregator page as their citation — never invent a URL.
  const sourceUrl =
    source === "ebay" && /^\d+$/.test(itemId)
      ? `https://www.ebay.com/itm/${itemId}`
      : (row.nativeHref ?? row.sourceUrl);
  const isGraded = grade != null;
  return {
    itemId,
    source,
    saleType: row.saleType,
    hammerPriceCents: row.priceCents,
    buyerPremiumCents: null,
    allInPriceCents: row.priceCents,
    isGraded,
    grader: isGraded ? grade.company.trim().toUpperCase() : null,
    grade: isGraded ? grade.grade.trim() : null,
    conditionRaw: isGraded ? null : row.conditionRaw,
    certNumber: row.certNumber,
    certMissing: isGraded && row.certNumber == null,
    bidCount: null,
    soldAt: row.soldAt,
    sourceUrl,
    listingTitleRaw: row.title,
    flags: junkFlagsForTitle(row.title),
    tier: null,
    venue: null,
    paymentStatus: null,
    paymentConfirmed: null,
    isEstimate: false,
    provenance: "collector",
  };
}

/** One lane's outcome inside a fetch-series run. */
export type FreeLanePerSource = {
  source: FreeLaneSource;
  /** The page URL fetched (null when the source has no URL for this card). */
  url: string | null;
  /** Rows parsed off the page. */
  fetched: number;
  /** Rows that survived grade matching + normalization. */
  kept: number;
  /** True when the source answered 429/403 — backed off, resume next run. */
  walled: boolean;
  /** True when the source was skipped because a recent wall is still cooling down. */
  skippedWalled: boolean;
};

export type FreeLaneResult = {
  sales: CanonicalSale[];
  perSource: FreeLanePerSource[];
  /** True when any lane was walled this run. */
  walled: boolean;
};

export type FreeLaneFetch = (url: string) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

export type FreeLaneDeps = {
  /** Override for tests — defaults to the live page fetch. */
  fetchPage?: FreeLaneFetch;
  /** Override for tests — defaults to the per-source scrape delay. */
  delayMs?: number;
  /** Lanes to try, in order — defaults to FREE_LANE_SOURCES. */
  sources?: readonly FreeLaneSource[];
  /** Stop once this many kept sales are in hand — defaults to FREE_LANE_LIMIT. */
  limit?: number;
};

/** The real page fetcher: one GET, 15s cap, redirects refused. A wall or failure answers ok:false, never throws. */
export async function fetchFreeLanePage(url: string): Promise<{ ok: boolean; status: number; text: () => Promise<string> }> {
  try {
    const response = await fetch(url, {
      headers: { "user-agent": "Charsi/1.0 (free-lane sales collector)", accept: "text/html" },
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
    });
    return { ok: response.ok, status: response.status, text: () => response.text() };
  } catch {
    return { ok: false, status: 0, text: async () => "" };
  }
}

/**
 * In-process wall memory: source -> epoch ms the wall cools down
 * until. Serverless instances do not share it, so it is a
 * best-effort brake inside one run, not a cross-run store — the
 * run result still logs every wall so the next tick can see it.
 */
const walledUntil = new Map<string, number>();

/** Test hook: forget every wall (tests only — never called in production paths). */
export function __resetFreeLaneWalls(): void {
  walledUntil.clear();
}

/**
 * THE shared fetch-series function: resolve one (print, grade,
 * grader) series to its sold listings across the free lanes, newest
 * lanes first, stopping once `limit` kept sales are in hand. The
 * sales-poll calls it on its free ticks and the on-demand slice
 * calls it when a user views/searches a card — same function, same
 * funnel. A walled lane is logged and skipped, never retried in a
 * tight loop; a 404/empty page is a miss, not an error.
 */
export async function fetchFreeLaneSeries(
  card: PublicCard,
  printSlug: string | null,
  grade: SoldGrade,
  deps: FreeLaneDeps = {},
): Promise<FreeLaneResult> {
  const fetchPage = deps.fetchPage ?? fetchFreeLanePage;
  const sources = deps.sources ?? FREE_LANE_SOURCES;
  const limit = deps.limit ?? FREE_LANE_LIMIT;
  const sales: CanonicalSale[] = [];
  const perSource: FreeLanePerSource[] = [];
  let walled = false;
  for (const source of sources) {
    if (sales.length >= limit) break;
    const url = freeLaneUrlForSource(source, card, printSlug, grade);
    if (!url) {
      perSource.push({ source, url: null, fetched: 0, kept: 0, walled: false, skippedWalled: false });
      continue;
    }
    const until = walledUntil.get(source) ?? 0;
    if (Date.now() < until) {
      perSource.push({ source, url, fetched: 0, kept: 0, walled: false, skippedWalled: true });
      continue;
    }
    const delayMs = deps.delayMs ?? freeLaneTolerance(source).delayMs;
    if (perSource.length > 0 && delayMs > 0) await sleep(delayMs);
    const page = await fetchPage(url).catch(() => ({ ok: false, status: 0, text: async () => "" }));
    if (!page.ok) {
      if (isWalledStatus(page.status)) {
        walled = true;
        walledUntil.set(source, Date.now() + backoffMsFor(source as CollectorSource, 1));
        perSource.push({ source, url, fetched: 0, kept: 0, walled: true, skippedWalled: false });
      } else {
        // 404 / network failure: a miss, not an error — move on.
        perSource.push({ source, url, fetched: 0, kept: 0, walled: false, skippedWalled: false });
      }
      continue;
    }
    const html = await page.text().catch(() => "");
    const rows = parseFreeLanePage(source, html, url, grade);
    const kept = rows
      .map((row) => normalizeFreeLaneRow(row, card, grade))
      .filter((sale): sale is CanonicalSale => sale !== null);
    sales.push(...kept);
    perSource.push({ source, url, fetched: rows.length, kept: kept.length, walled: false, skippedWalled: false });
  }
  return { sales, perSource, walled };
}
