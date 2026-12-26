import { getCatalog, toPublic } from "./catalog";
import { medianCentsOf, sourceLabel } from "./comp-engine";
import { marketFor } from "./ebay";
import { generateAnswer, type GeminiResult } from "./gemini";
import { ebaySearchUrl } from "./links";
import { gradesInTitle, type GradeAsk } from "./listing-match";
import { getLatestSold, getPriceSales, gradeScope, type PriceSaleRow } from "./price-history";
import { quotesFor } from "./prices";
import { printKey, printsForCard, type Print } from "./prints";
import { cardHref } from "./printing";
import { resolveText } from "./resolve";
import { buildGraderOnlySoldQuery, buildSoldQuery, fetchSoldComps, type SoldCompsResult } from "./soldcomps";
import { enqueueOnDemandSales } from "./sales-ondemand";
import { money } from "./format";
import { withTimeout, TimeoutError } from "./timeout";
import {
  detectFavoriteIntent,
  favoriteCard,
  favoriteConfirmation,
  gradeFromQuery,
  watchCard,
  watchConfirmation,
  defaultAlertStore,
  defaultWatchStore,
  type AlertStore,
  type WatchStore,
} from "./discord-watch";
import type { Listing, PublicCard } from "./types";

/**
 * Discord bot command logic (slice 2: /listings + /card). Server-only:
 * the interaction handler and the /api/bot/* routes both call these —
 * no card logic lives in the Discord transport layer, and no Discord
 * type appears here. eBay work goes through marketFor, the same lanes
 * the card page uses, so the 8-minute lane cache is the bot's cache
 * (spec §3: 5–15 min).
 *
 * Deadlines: every external call in the deferred commands is bounded
 * by BOT_STAGE_TIMEOUT_MS (5s). The three stages of an ask — detail
 * (5s) + Gemini (5s) — fit inside the route's 12s overall deadline
 * with room to spare, so a slow eBay/Neon/Gemini call degrades the
 * answer instead of leaving the user on "Thinking" (2026-12-21 /ask
 * hang: the Neon DB query in getLatestSold had no timeout at all).
 */

/** Per-stage deadline for the prints / market / solds / Gemini steps. */
export const BOT_STAGE_TIMEOUT_MS = 5_000;

/** One terse log line per step, so the next hang is diagnosable from Vercel logs: which step, which card, how long. */
function logStep(step: string, cardId: string, started: number): void {
  console.log(`[discord-bot] ${step} card=${cardId} elapsedMs=${Date.now() - started}`);
}

export type CardSummary = {
  id: string;
  name: string;
  setName: string;
  number: string;
  rarity: string;
  image: string | null;
  /** Relative Charsi card URL, e.g. /card/np-39. */
  url: string;
  ebayUrl: string;
};

export function cardSummary(card: PublicCard): CardSummary {
  return {
    id: card.id,
    name: card.name,
    setName: card.setName,
    number: card.number,
    rarity: card.rarity,
    image: card.large || card.small || null,
    url: cardHref(card.id),
    ebayUrl: ebaySearchUrl(card, "bin", null, "", null, null),
  };
}

export type CardResolution = {
  status: "matched" | "ambiguous" | "unmatched";
  card: PublicCard | null;
  /** The finish the query asked for, when the resolver found one. */
  finish: "normal" | "holo" | "reverse" | null;
  alternatives: PublicCard[];
};

/**
 * Resolve one card query through the same fuzzy resolver the desk and
 * import use. "matched" carries the card; "ambiguous" carries up to 3
 * alternatives for the disambiguation buttons; "unmatched" carries
 * whatever closest alternatives the resolver found, if any. Throws
 * RangeError for multi-line input over the resolver's line cap — the
 * callers turn that into "keep it to one card".
 */
export function resolveCardQuery(query: string): CardResolution {
  const trimmed = query.trim();
  if (!trimmed) return { status: "unmatched", card: null, finish: null, alternatives: [] };
  const catalog = getCatalog();
  const item = resolveText(catalog, trimmed)[0];
  if (!item) return { status: "unmatched", card: null, finish: null, alternatives: [] };
  const alternatives = item.alternatives.slice(0, 3);
  // The finish is a property of the query parse, not the match — an
  // ambiguous "rayquaza ex reverse holo" still wants reverse-holo
  // listings once the user picks a card, so it travels with the result
  // in every branch.
  if (item.status === "matched" && item.card) {
    return { status: "matched", card: item.card, finish: item.finish, alternatives };
  }
  if (item.status === "ambiguous") {
    return { status: "ambiguous", card: null, finish: item.finish, alternatives };
  }
  return { status: "unmatched", card: null, finish: item.finish, alternatives };
}

/**
 * Parse a grade option like "PSA 8", "BGS 9.5", "8", or "raw". A bare
 * number means PSA — the default grader. Returns null for empty input
 * (no grade filter) and for input that names no grade at all; the
 * caller treats a non-empty null as a bad grade.
 */
export function parseGradeAsk(value: unknown): GradeAsk | "raw" | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^raw$/i.test(trimmed)) return "raw";
  const found = gradesInTitle(trimmed);
  if (found.length === 1) return found[0] as GradeAsk;
  if (found.length > 1) return null;
  const bare = /^([0-9]{1,2}(?:\.5)?)$/.exec(trimmed);
  if (bare) return { company: "PSA", grade: bare[1] as string };
  return null;
}

export type BotSort = "newest" | "ending-soonest";

export function parseBotSort(value: unknown): BotSort | null {
  if (value === "newest" || value === "ending-soonest") return value;
  return null;
}

function timeOr(value: string | null, fallback: number): number {
  if (!value) return fallback;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : fallback;
}

/**
 * Pure: order combined eBay lanes for the bot. Newest first by listed
 * date; ending-soonest by end date. Rows without a date sort last
 * either way.
 */
export function sortListingsForBot(listings: Listing[], sort: BotSort): Listing[] {
  if (sort === "ending-soonest") {
    return [...listings].sort((a, b) => timeOr(a.endsAt, Number.POSITIVE_INFINITY) - timeOr(b.endsAt, Number.POSITIVE_INFINITY));
  }
  return [...listings].sort((a, b) => timeOr(b.listedAt, Number.NEGATIVE_INFINITY) - timeOr(a.listedAt, Number.NEGATIVE_INFINITY));
}

/**
 * Live eBay listings for one resolved card: both lanes (auctions +
 * buy-it-now) from marketFor, deduped, ordered, top 5. The resolver's
 * finish becomes the printing scope, so "reverse holo" filters the
 * same way the card page does; the grade matcher is the precision
 * layer, never assumed from the query. Returns configured: false when
 * eBay is not set up.
 */
export function dedupeListings(listings: Listing[]): Listing[] {
  const seen = new Set<string>();
  return listings.filter((listing) => {
    const key = listing.itemId ?? listing.url;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function searchListingsForCard(
  card: PublicCard,
  grade: GradeAsk | "raw" | null,
  sort: BotSort,
  finish: "normal" | "holo" | "reverse" | null,
): Promise<{ listings: Listing[]; searchUrl: string; configured: boolean }> {
  const printing = finish === "holo" || finish === "reverse" ? finish : null;
  const market = await marketFor([{ card, printing, grade }]);
  if (!market.configured) return { listings: [], searchUrl: "", configured: false };
  const lane = market.results[0];
  if (!lane) return { listings: [], searchUrl: "", configured: true };
  const deduped = dedupeListings([...lane.auctions.listings, ...lane.buyNow.listings]);
  const searchUrl = sort === "ending-soonest" ? lane.auctions.searchUrl : lane.buyNow.searchUrl;
  return { listings: sortListingsForBot(deduped, sort).slice(0, 5), searchUrl, configured: true };
}

export type BotListingsResult =
  | {
      ok: true;
      card: CardSummary;
      grade: GradeAsk | "raw" | null;
      sort: BotSort;
      listings: Listing[];
      searchUrl: string;
      configured: boolean;
    }
  | { ok: false; reason: "ambiguous" | "unmatched"; alternatives: CardSummary[]; finish: "normal" | "holo" | "reverse" | null };

export async function runListingsLookup(query: string, grade: GradeAsk | "raw" | null, sort: BotSort): Promise<BotListingsResult> {
  const resolved = resolveCardQuery(query);
  if (!resolved.card) {
    return {
      ok: false,
      reason: resolved.status === "ambiguous" ? "ambiguous" : "unmatched",
      alternatives: resolved.alternatives.map(cardSummary),
      finish: resolved.finish,
    };
  }
  const searched = await searchListingsForCard(resolved.card, grade, sort, resolved.finish);
  return {
    ok: true,
    card: cardSummary(resolved.card),
    grade,
    sort,
    listings: searched.listings,
    searchUrl: searched.searchUrl,
    configured: searched.configured,
  };
}

export type BotCardResult = { ok: true; card: CardSummary } | { ok: false; reason: "ambiguous" | "unmatched"; alternatives: CardSummary[] };

export function runCardLookup(query: string): BotCardResult {
  const resolved = resolveCardQuery(query);
  if (!resolved.card) {
    return {
      ok: false,
      reason: resolved.status === "ambiguous" ? "ambiguous" : "unmatched",
      alternatives: resolved.alternatives.map(cardSummary),
    };
  }
  return { ok: true, card: cardSummary(resolved.card) };
}

/** Live eBay for one card, as a count + price range — never individual listings. */
export type CardMarketSummary = {
  configured: boolean;
  count: number;
  min: number | null;
  max: number | null;
  searchUrl: string;
};

/** The latest cached SoldComps median for one print, from price_history. */
export type CardSoldSummary = {
  medianCents: number;
  saleCount: number;
  day: string;
};

/**
 * The full /card answer: the catalog card, the finish the query asked
 * for (if any), the prints the price feed reports, the eBay market
 * summary, and the cached sold median. The finish travels with the
 * result so the answer is about the print the user asked for — a
 * reverse-holo ask never lands on the normal print.
 */
export type BotCardDetail =
  | {
      ok: true;
      card: CardSummary;
      finish: "normal" | "holo" | "reverse" | null;
      prints: Print[];
      /** The print the requested finish maps to, when the feed reports it. */
      requestedPrint: Print | null;
      market: CardMarketSummary;
      sold: CardSoldSummary | null;
    }
  | {
      ok: false;
      reason: "ambiguous" | "unmatched";
      alternatives: CardSummary[];
      finish: "normal" | "holo" | "reverse" | null;
    };

/**
 * Pure: which print's sold data the /card answer should show. Prefer a
 * print with the requested finish and no edition (the plain holo, not
 * the 1st-edition holo); fall back to any print with that finish, then
 * to the card's default "normal" print — the same default the card
 * page uses.
 */
export function soldPrintSlug(prints: Print[], finish: "normal" | "holo" | "reverse" | null): string {
  const wanted = finish ?? "normal";
  const matching = prints.filter((print) => print.finish === wanted);
  const plain = matching.find((print) => print.edition == null);
  if (plain) return plain.slug;
  if (matching[0]) return matching[0].slug;
  return "normal";
}

/** The prints the price feed reports for one card. A feed failure degrades to no prints — never fails a /card answer. Exported for /drop, which needs the same print for the listing it creates. */
export async function printsForBotCard(card: PublicCard): Promise<Print[]> {
  try {
    const quotes = await quotesFor([card.id]);
    const quote = quotes[card.id];
    return quote ? printsForCard(card.id, quote.variants) : [];
  } catch {
    return [];
  }
}

/** Count + price range across both eBay lanes, scoped to the requested finish (and grade, when given). Prices are USD; unpriced rows don't move the range. */
async function summarizeMarketForCard(
  card: PublicCard,
  finish: "normal" | "holo" | "reverse" | null,
  grade: GradeAsk | "raw" | null = null,
): Promise<CardMarketSummary> {
  const printing = finish === "holo" || finish === "reverse" ? finish : null;
  const market = await marketFor([{ card, printing, grade }]);
  if (!market.configured) return { configured: false, count: 0, min: null, max: null, searchUrl: "" };
  const lane = market.results[0];
  if (!lane) return { configured: true, count: 0, min: null, max: null, searchUrl: "" };
  const listings = dedupeListings([...lane.auctions.listings, ...lane.buyNow.listings]);
  const priced = listings.map((listing) => listing.price).filter((price): price is number => typeof price === "number" && Number.isFinite(price));
  return {
    configured: true,
    count: listings.length,
    min: priced.length > 0 ? Math.min(...priced) : null,
    max: priced.length > 0 ? Math.max(...priced) : null,
    searchUrl: lane.buyNow.searchUrl,
  };
}

/** The cached sold median for the print the query's finish maps to. Reads price_history only — never calls SoldComps live, so a /card answer costs no sold credits. */
async function soldSummaryForCard(card: PublicCard, prints: Print[], finish: "normal" | "holo" | "reverse" | null): Promise<CardSoldSummary | null> {
  const slug = soldPrintSlug(prints, finish);
  const row = await getLatestSold(printKey(card.id, slug));
  if (!row) return null;
  return { medianCents: row.medianCents, saleCount: row.saleCount, day: row.day };
}

/** Full /card detail for an already-resolved card. Market + sold lookups run in parallel; either failing degrades to an empty summary, never to a failed answer. Each stage is deadline-bounded — a slow Scrydex/eBay/Neon call degrades its own piece instead of hanging the whole answer (2026-12-21 /ask hang: the Neon query in getLatestSold had no timeout). */
export async function runCardDetailForCard(card: PublicCard, finish: "normal" | "holo" | "reverse" | null): Promise<Extract<BotCardDetail, { ok: true }>> {
  const started = Date.now();
  const prints = await withTimeout(printsForBotCard(card), BOT_STAGE_TIMEOUT_MS, "prints").catch((error: unknown) => {
    console.error("[discord-bot] prints degraded", { card: card.id, error: error instanceof Error ? error.message : String(error) });
    return [];
  });
  logStep("prints done", card.id, started);
  const requestedPrint = finish ? (prints.find((print) => print.finish === finish && print.edition == null) ?? prints.find((print) => print.finish === finish) ?? null) : null;
  const [market, sold] = await Promise.all([
    withTimeout(summarizeMarketForCard(card, finish), BOT_STAGE_TIMEOUT_MS, "ebay market").catch((): CardMarketSummary => ({ configured: false, count: 0, min: null, max: null, searchUrl: "" })),
    withTimeout(soldSummaryForCard(card, prints, finish), BOT_STAGE_TIMEOUT_MS, "sold summary").catch((): CardSoldSummary | null => null),
  ]);
  logStep("market+solds done", card.id, started);
  // Slice 3a: the card resolved, so ask for a fresh check of its raw
  // series — the next /card (or card page) shows the new rows. One
  // indexed upsert, no fetch, no reply-text change; the enqueue
  // degrades silently and never fails the answer. (runAskForCard and
  // the favorite-intent path share this function, so /ask enqueues
  // the same series too — same resolution, same cooldown gate.)
  const slug = soldPrintSlug(prints, finish);
  await enqueueOnDemandSales({ printKey: printKey(card.id, slug), scope: "raw", cardId: card.id, printSlug: slug, source: "bot" }).catch(
    () => undefined,
  );
  return { ok: true, card: cardSummary(card), finish, prints, requestedPrint, market, sold };
}

/** Full /card detail for a query string: resolve first, then the detail. The failure branch carries the finish so disambiguation can show it. */
export async function runCardDetail(query: string): Promise<BotCardDetail> {
  const resolved = resolveCardQuery(query);
  if (!resolved.card) {
    return {
      ok: false,
      reason: resolved.status === "ambiguous" ? "ambiguous" : "unmatched",
      alternatives: resolved.alternatives.map(cardSummary),
      finish: resolved.finish,
    };
  }
  return runCardDetailForCard(resolved.card, resolved.finish);
}

/**
 * The grader /lastsold filters by. PSA is the default when a bare
 * grade is given (parseGradeAsk); this option only switches it.
 */
export type BotGrader = "PSA" | "BGS" | "CGC";

export function parseBotGrader(value: unknown): BotGrader | null {
  if (typeof value !== "string") return null;
  const upper = value.trim().toUpperCase();
  if (upper === "PSA" || upper === "BGS" || upper === "CGC") return upper;
  return null;
}

/**
 * Pure: the grade a lastsold lookup actually queries. A grader option
 * overrides the company of a given grade ("8" + BGS → BGS 8); a bare
 * grader with no grade stays null so the caller uses the grader-only
 * query instead. Raw stays raw — a grader needs a grade, and the
 * route rejects that combination before it gets here.
 */
export function effectiveSoldGrade(grade: GradeAsk | "raw" | null, grader: BotGrader | null): GradeAsk | "raw" | null {
  if (grade === "raw" || grade === null) return grade;
  if (!grader) return grade;
  return { company: grader, grade: grade.grade };
}

/** One recent sale for the bot: price, date, marketplace, grade — source-tagged so house/Alt rows can merge in later. */
export type BotSoldRow = {
  priceCents: number;
  /** ISO date/time the sale happened, or null. */
  soldAt: string | null;
  title: string;
  url: string | null;
  source: "eBay" | "Fanatics" | "Goldin" | "Alt" | "Heritage" | "Charsi";
  /** The grade the row was matched on, when the lookup was graded. */
  grade: GradeAsk | null;
};

export type BotLastsoldResult =
  | {
      ok: true;
      card: CardSummary;
      grade: GradeAsk | "raw" | null;
      grader: BotGrader | null;
      finish: "normal" | "holo" | "reverse" | null;
      /** Newest first, at most 5 — the newest real sales. */
      sales: BotSoldRow[];
      /** Stats median across every matching sale (not just the shown rows), or null. */
      medianCents: number | null;
      /** Clean sales behind the stats. */
      saleCount: number;
      configured: boolean;
      /**
       * Slice 18: true when SoldComps is unconfigured and the answer
       * comes from stored sales only (Goldin / Fanatics / Heritage /
       * Charsi rows in price_sales). The median then covers the stored
       * rows, not the SoldComps population.
       */
      storedOnly: boolean;
      /** Slice 18: house/Charsi sources among the shown sales, in display order. */
      houseSources: string[];
    }
  | { ok: false; reason: "ambiguous" | "unmatched"; alternatives: CardSummary[]; finish: "normal" | "holo" | "reverse" | null };

export type LastsoldDeps = {
  /** Override for tests — defaults to the SoldComps client. */
  fetchSold?: (query: string, limit: number) => Promise<SoldCompsResult>;
  /** Override for tests — defaults to getPriceSales (stored house + Charsi rows). */
  fetchStoredSales?: (printKeyValue: string, scope: string, days: number) => Promise<PriceSaleRow[]>;
};

/** Newest rows shown per /lastsold answer: 20 + 5 = 25 SoldComps credits per lookup. */
const LASTSOLD_LIMIT = 5;

/**
 * Pure: which print slug a /lastsold SoldComps query should name.
 * An explicitly asked finish names that finish — the matching print
 * when the feed reports one, else the finish itself, so the query
 * never falls back to a print the card does not have. With no finish
 * asked, the card's real default print: a normal print when the feed
 * reports one (the raw non-holo query names the finish so holo
 * copies do not match), else the first edition-less print the feed
 * reports — a holo-only card like Karen's Umbreon has no non-holo
 * print, so asserting "non-holo" can never match its sales. Null
 * when the feed reports nothing and no finish was asked: the caller
 * omits the finish term rather than guessing a print.
 */
export function lastsoldPrintSlug(
  prints: Print[],
  finish: "normal" | "holo" | "reverse" | null,
): string | null {
  if (finish) {
    const matching = prints.filter((print) => print.finish === finish);
    const plain = matching.find((print) => print.edition == null);
    if (plain) return plain.slug;
    if (matching[0]) return matching[0].slug;
    return finish;
  }
  const normal = prints.find((print) => print.finish === "normal" && print.edition == null) ?? prints.find((print) => print.finish === "normal");
  if (normal) return normal.slug;
  const plain = prints.find((print) => print.edition == null);
  if (plain) return plain.slug;
  if (prints[0]) return prints[0].slug;
  return null;
}

/**
 * Pure: the SoldComps query for a lastsold lookup. A graded ask uses
 * the company + grade terms; a bare grader uses the grader-only
 * query; anything else is the raw query. A null print slug omits the
 * finish term entirely — the feed reported no prints, so there is no
 * print to name. The caller rejects raw + grader before this runs.
 */
export function soldQueryForLastsold(
  card: PublicCard,
  printSlug: string | null,
  grade: GradeAsk | "raw" | null,
  grader: BotGrader | null,
): string {
  // Raw always wins: an ungraded ask must never fall through to the
  // grader-only query, even if a caller passes a grader alongside it
  // (the route rejects raw + grader, but this helper must be safe for
  // direct callers too).
  if (grade === "raw") return buildSoldQuery(card, printSlug, null);
  const effective = effectiveSoldGrade(grade, grader);
  if (effective && effective !== "raw") return buildSoldQuery(card, printSlug, effective);
  if (grader) return buildGraderOnlySoldQuery(card, printSlug, grader);
  return buildSoldQuery(card, printSlug, null);
}

/** Pure: one stored price_sales row onto a /lastsold row, or null when it is not a house/Charsi sale. eBay rows are never re-read from storage — the live SoldComps rows already hold them. */
export function houseRowFromPriceSale(row: PriceSaleRow, rowGrade: GradeAsk | null): BotSoldRow | null {
  if (row.source !== "goldin" && row.source !== "fanatics" && row.source !== "heritage" && row.source !== "charsi_internal") return null;
  if (row.priceCents <= 0) return null;
  return {
    priceCents: row.priceCents,
    soldAt: row.soldAt,
    title: row.title || "Sale",
    url: row.url,
    source: row.source === "goldin" ? "Goldin" : row.source === "fanatics" ? "Fanatics" : row.source === "heritage" ? "Heritage" : "Charsi",
    grade: rowGrade,
  };
}

/** Pure: merge the live eBay rows with stored house rows, newest first, capped — a stored row whose URL already appears in the eBay rows is the same sale twice, so the live one wins. */
export function mergeLastsoldRows(ebayRows: BotSoldRow[], houseRows: BotSoldRow[], limit: number): BotSoldRow[] {
  const seen = new Set<string>();
  for (const row of ebayRows) seen.add(row.url ?? row.title);
  const merged = [...ebayRows];
  for (const row of houseRows) {
    const key = row.url ?? row.title;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(row);
  }
  return merged
    .sort((a, b) => timeOr(b.soldAt, Number.NEGATIVE_INFINITY) - timeOr(a.soldAt, Number.NEGATIVE_INFINITY))
    .slice(0, Math.max(0, Math.floor(limit) || 0));
}

/**
 * /lastsold for an already-resolved card: one SoldComps lookup for
 * this card + grade — never a fan-out per print, and the stats median
 * covers every matching sale while the shown rows are the newest 5.
 * A failed call degrades to empty sales, never to a failed answer.
 *
 * Slice 18: stored house + Charsi rows (Goldin / Fanatics / Heritage
 * / charsi_internal in price_sales, same print + grade scope) merge
 * into the shown rows, newest first — eBay rows are NOT re-read from
 * storage, so a SoldComps sale can never appear twice. The headline
 * median stays the SoldComps population median while SoldComps is
 * connected (it covers every matching sale; five newest rows cannot
 * beat it); when SoldComps is unconfigured the answer falls back to
 * the stored rows alone, with the median over those rows.
 */
export async function runLastsoldForCard(
  card: PublicCard,
  finish: "normal" | "holo" | "reverse" | null,
  grade: GradeAsk | "raw" | null,
  grader: BotGrader | null,
  deps: LastsoldDeps = {},
): Promise<Extract<BotLastsoldResult, { ok: true }>> {
  const prints = await withTimeout(printsForBotCard(card), BOT_STAGE_TIMEOUT_MS, "prints").catch((): Print[] => []);
  const slug = lastsoldPrintSlug(prints, finish);
  const query = soldQueryForLastsold(card, slug, grade, grader);
  const fetchSold = deps.fetchSold ?? fetchSoldComps;
  let result: SoldCompsResult;
  try {
    result = await withTimeout(fetchSold(query, LASTSOLD_LIMIT), BOT_STAGE_TIMEOUT_MS, "soldcomps");
  } catch {
    result = { configured: true, medianCents: null, p25Cents: null, p75Cents: null, count: 0, items: [] };
  }
  const effective = effectiveSoldGrade(grade, grader);
  const rowGrade = effective && effective !== "raw" ? effective : null;
  const scope = gradeScope(rowGrade);
  // Stored house + Charsi rows for the same print + grade scope. A
  // null slug means the feed reported no prints, so there is no print
  // key to match stored rows against — skip the merge, never guess.
  let storedRows: PriceSaleRow[] = [];
  if (slug) {
    const fetchStored = deps.fetchStoredSales ?? getPriceSales;
    storedRows = await withTimeout(fetchStored(printKey(card.id, slug), scope, 90), BOT_STAGE_TIMEOUT_MS, "stored sales").catch((): PriceSaleRow[] => []);
  }
  const houseRows: BotSoldRow[] = storedRows
    .map((row) => houseRowFromPriceSale(row, rowGrade))
    .filter((row): row is BotSoldRow => row !== null);
  const base = {
    ok: true as const,
    card: cardSummary(card),
    grade,
    grader,
    finish,
    sales: [] as BotSoldRow[],
    medianCents: null as number | null,
    saleCount: 0,
    configured: true,
    storedOnly: false,
    houseSources: [] as string[],
  };
  if (!result.configured) {
    // SoldComps is down or unconfigured: answer from the stored rows
    // alone when there are any, with the median over those rows.
    if (houseRows.length === 0) return { ...base, configured: false };
    const sales = [...houseRows]
      .sort((a, b) => timeOr(b.soldAt, Number.NEGATIVE_INFINITY) - timeOr(a.soldAt, Number.NEGATIVE_INFINITY))
      .slice(0, LASTSOLD_LIMIT);
    return {
      ...base,
      sales,
      medianCents: medianCentsOf(houseRows.map((row) => row.priceCents)),
      saleCount: houseRows.length,
      storedOnly: true,
      houseSources: [...new Set(houseRows.map((row) => sourceLabel(row.source.toLowerCase())))],
    };
  }
  const seen = new Set<string>();
  const sales = mergeLastsoldRows(
    result.items
      .filter((item) => {
        if (item.flags.length > 0 || item.priceCents == null) return false;
        const key = item.itemId ?? item.url ?? item.title;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((item): BotSoldRow => ({ priceCents: item.priceCents as number, soldAt: item.soldAt, title: item.title, url: item.url, source: "eBay", grade: rowGrade })),
    houseRows,
    LASTSOLD_LIMIT,
  );
  return {
    ...base,
    sales,
    medianCents: result.medianCents,
    saleCount: result.count,
    houseSources: [...new Set(houseRows.map((row) => sourceLabel(row.source.toLowerCase())))],
  };
}

/** /lastsold for a query string: resolve first, then the lookup. The failure branch carries the finish so disambiguation can show it. The grade may be typed in the card text ("Karen's Umbreon psa 8") instead of the grade option — the resolver tolerates it, but the lookup never saw it, so a graded ask ran raw. The option wins when both name a grade. */
export async function runLastsoldLookup(
  query: string,
  grade: GradeAsk | "raw" | null,
  grader: BotGrader | null,
  deps: LastsoldDeps = {},
): Promise<BotLastsoldResult> {
  const resolved = resolveCardQuery(query);
  if (!resolved.card) {
    return {
      ok: false,
      reason: resolved.status === "ambiguous" ? "ambiguous" : "unmatched",
      alternatives: resolved.alternatives.map(cardSummary),
      finish: resolved.finish,
    };
  }
  const askGrade = grade ?? parseGradeAsk(query);
  return runLastsoldForCard(resolved.card, resolved.finish, askGrade, grader, deps);
}

/**
 * Pure: the derived /price estimate from a sold median and a live
 * listing range. Both inputs together bound the range; either alone
 * stands on its own; neither means no estimate at all — never a
 * made-up number.
 */
export type PriceEstimate =
  | { kind: "range"; lowCents: number; highCents: number }
  | { kind: "single"; cents: number }
  | { kind: "none" };

export function estimatePriceRange(soldMedianCents: number | null, liveMin: number | null, liveMax: number | null): PriceEstimate {
  const liveLow = liveMin != null ? Math.round(liveMin * 100) : null;
  const liveHigh = liveMax != null ? Math.round(liveMax * 100) : null;
  if (soldMedianCents != null && liveLow != null && liveHigh != null) {
    return { kind: "range", lowCents: Math.min(soldMedianCents, liveLow), highCents: Math.max(soldMedianCents, liveHigh) };
  }
  if (soldMedianCents != null) return { kind: "single", cents: soldMedianCents };
  if (liveLow != null && liveHigh != null) return { kind: "range", lowCents: liveLow, highCents: liveHigh };
  return { kind: "none" };
}

export type BotPriceResult =
  | {
      ok: true;
      card: CardSummary;
      grade: GradeAsk | "raw" | null;
      finish: "normal" | "holo" | "reverse" | null;
      estimate: PriceEstimate;
      lastsold: Extract<BotLastsoldResult, { ok: true }>;
      market: CardMarketSummary;
    }
  | { ok: false; reason: "ambiguous" | "unmatched"; alternatives: CardSummary[]; finish: "normal" | "holo" | "reverse" | null };

/** /price for an already-resolved card: one sold lookup plus the live market summary, in parallel; either failing degrades, never fails the answer. */
export async function runPriceForCard(
  card: PublicCard,
  finish: "normal" | "holo" | "reverse" | null,
  grade: GradeAsk | "raw" | null,
  deps: LastsoldDeps = {},
): Promise<Extract<BotPriceResult, { ok: true }>> {
  const [lastsold, market] = await Promise.all([
    runLastsoldForCard(card, finish, grade, null, deps),
    withTimeout(summarizeMarketForCard(card, finish, grade), BOT_STAGE_TIMEOUT_MS, "ebay market").catch((): CardMarketSummary => ({ configured: false, count: 0, min: null, max: null, searchUrl: "" })),
  ]);
  // Slice 3a: same ask as /card, for the print + grade this lookup
  // resolved — no fetch, no reply-text change, never fails the
  // answer. printsForBotCard rides the bot's 8-minute quotes cache,
  // which runLastsoldForCard just warmed.
  const prints = await printsForBotCard(card).catch((): Print[] => []);
  const slug = lastsoldPrintSlug(prints, finish) ?? "normal";
  const scope = grade === "raw" || grade == null ? "raw" : gradeScope(grade);
  await enqueueOnDemandSales({ printKey: printKey(card.id, slug), scope, cardId: card.id, printSlug: slug, source: "bot" }).catch(
    () => undefined,
  );
  return {
    ok: true,
    card: cardSummary(card),
    grade,
    finish,
    estimate: estimatePriceRange(lastsold.medianCents, market.min, market.max),
    lastsold,
    market,
  };
}

/** /price for a query string: resolve first, then the estimate. The failure branch carries the finish so disambiguation can show it. A grade typed in the card text is picked up here too — /price shares the sold lookup, so it had the same discarded-grade bug. */
export async function runPriceLookup(query: string, grade: GradeAsk | "raw" | null, deps: LastsoldDeps = {}): Promise<BotPriceResult> {
  const resolved = resolveCardQuery(query);
  if (!resolved.card) {
    return {
      ok: false,
      reason: resolved.status === "ambiguous" ? "ambiguous" : "unmatched",
      alternatives: resolved.alternatives.map(cardSummary),
      finish: resolved.finish,
    };
  }
  const askGrade = grade ?? parseGradeAsk(query);
  return runPriceForCard(resolved.card, resolved.finish, askGrade, deps);
}

/**
 * PSA questions /ask must never send to the LLM (PSA Data License
 * Terms §4(a)(xii) and §4(b)(iii): no PSA Data in any prompt, RAG
 * system, embedding, or AI output). A question about population
 * counts, a cert number, or a slab photo gets a deterministic
 * template reply instead — no Gemini call at all.
 */
export type PsaQuestionKind = "popcount" | "cert";

export function detectPsaQuestion(question: string): PsaQuestionKind | null {
  const text = question.toLowerCase();
  // Population: "popcount", "population", "the pop of", "how many
  // graded" / "how many PSA 10s", or a bare "pop" next to a counting
  // word. A bare "pop" alone (e.g. "pop art") is not a population
  // question.
  if (
    /\bpop\s*count\b/.test(text) ||
    /\bpopulation\b/.test(text) ||
    /\bpop of\b/.test(text) ||
    /\bhow many\b[^.?]*\bgraded\b/.test(text) ||
    /\bhow many\b[^.?]*\b(psa|bgs|cgc|tag|sgc)\b/.test(text) ||
    (/\bpop\b/.test(text) && /\b(count|graded|total|report|census)\b/.test(text))
  ) {
    return "popcount";
  }
  // Cert: the word "cert" (with or without a number), a slab photo,
  // or an 8–10 digit run — the shape of a PSA cert number. Card
  // numbers are 1–4 digits, so they never trip this.
  if (
    /\bcert(ificate|ification)?\b/.test(text) ||
    /\bslab (photo|image|picture|pic)\b/.test(text) ||
    /\b\d{8,10}\b/.test(text)
  ) {
    return "cert";
  }
  return null;
}

/**
 * Pure: strip the question scaffolding off a free-text /ask question
 * so the card resolver sees a card query. Only words that never name
 * a card, a set, a finish, or a grade are dropped — "holo",
 * "reverse", "psa 8", set names, and card names all survive. A
 * question with no card left in it (e.g. "what's it worth?") returns
 * "" and the caller treats it as unmatched.
 */
const QUESTION_STOPWORDS = new Set([
  "what", "whats", "what's", "how", "much", "many", "is", "are", "was", "were", "do", "does", "did", "can", "could", "should", "would", "will",
  "tell", "me", "about", "please", "worth", "price", "value", "cost", "costs", "selling", "sell", "buy", "buying", "bought", "going", "go", "get", "getting",
  "check", "look", "looking", "think", "know", "the", "a", "an", "of", "in", "on", "at", "to", "for", "and", "or", "but", "with", "from", "by",
  "it", "its", "this", "that", "there", "here", "i", "you", "your", "my", "current", "right", "now", "today", "lately", "recent", "recently", "last",
  "sold", "sale", "sales", "market", "trending", "hot", "good", "deal", "fair", "average", "median", "range", "history", "track", "tracking", "watch",
]);

export function cardQueryFromQuestion(question: string): string {
  // The apostrophe stays: "karen's" must reach the resolver intact —
  // stripping it leaves a stray "s" token that dilutes the match and
  // turns a clear card into an ambiguous one.
  const tokens = question
    .replace(/[?!"“”]/g, " ")
    .split(/\s+/)
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token.length > 0 && !QUESTION_STOPWORDS.has(token));
  return tokens.join(" ");
}

/**
 * Pure: the grounded prompt for /ask. Built only from Charsi's own
 * data — the catalog card, the prints the feed reports, the live
 * eBay summary, and the cached sold median. No PSA Data is ever in
 * here: no population counts, no cert numbers, no slab images. The
 * model is told to answer only from this data and to say so when the
 * data doesn't cover the question.
 */
export function buildAskPrompt(question: string, detail: Extract<BotCardDetail, { ok: true }>): string {
  const { card, finish, prints, requestedPrint, market, sold } = detail;
  const lines: string[] = [
    "You are Charsi, a Pokémon card expert answering in Discord. Answer the user's question using ONLY the data below. Never invent a price, a sale, or a listing. If the data does not answer the question, say so plainly. Keep the answer short — 2 to 4 sentences. Prices are in USD.",
    "",
    `Question: ${question}`,
    "",
    `Card: ${card.name} — ${card.setName} #${card.number}${card.rarity ? ` · ${card.rarity}` : ""}`,
  ];
  if (prints.length > 0) {
    const shown = prints.slice(0, 8);
    const labels = shown.map((print) => (requestedPrint && print.slug === requestedPrint.slug ? `${print.label} (asked about)` : print.label));
    lines.push(`Prints: ${labels.join(", ")}${prints.length > shown.length ? ` +${prints.length - shown.length} more` : ""}`);
  }
  if (finish) lines.push(`Asked about: ${finish === "reverse" ? "Reverse Holo" : finish === "holo" ? "Holo" : "Normal"} print`);
  if (!market.configured) {
    lines.push("Live eBay: eBay isn't connected right now, so there are no live listings in this data.");
  } else if (market.count === 0) {
    lines.push("Live eBay: no live listings right now.");
  } else if (market.min != null && market.max != null) {
    const range = market.min === market.max ? `$${market.min.toFixed(2)}` : `$${market.min.toFixed(2)} – $${market.max.toFixed(2)}`;
    lines.push(`Live eBay: ${market.count} live listing${market.count === 1 ? "" : "s"}, ${range}`);
  } else {
    lines.push(`Live eBay: ${market.count} live listing${market.count === 1 ? "" : "s"}, prices not shown.`);
  }
  if (sold) {
    lines.push(`Recent sales: median $${(sold.medianCents / 100).toFixed(2)} across ${sold.saleCount} sale${sold.saleCount === 1 ? "" : "s"}, as of ${sold.day}.`);
  } else {
    lines.push("Recent sales: no recent sold data on file.");
  }
  return lines.join("\n");
}

export type AskDeps = {
  /** Override for tests — defaults to the Gemini client. */
  ask?: (prompt: string) => Promise<GeminiResult>;
  /** The Discord user asking, for favorite intents — no id means the favorite cannot be written. */
  userId?: string | null;
  /** Overrides for tests — defaults to the real wishlist/alert stores. */
  watchStore?: WatchStore;
  alertStore?: AlertStore;
};

export type BotAskResult =
  | {
      ok: true;
      question: string;
      card: CardSummary;
      detail: Extract<BotCardDetail, { ok: true }>;
      answer: string;
      /** True when Gemini timed out and `answer` is the deterministic data summary below instead of an AI answer. */
      degraded?: boolean;
      /** Set when the question was a favorite intent that was carried out deterministically — no LLM call was made. */
      favoriteAction?: "favorite" | "watch";
    }
  | { ok: false; reason: "ambiguous" | "unmatched"; alternatives: CardSummary[]; finish: "normal" | "holo" | "reverse" | null }
  | { ok: false; reason: "psa"; psaKind: PsaQuestionKind }
  | { ok: false; reason: "favorite-ambiguous"; alternatives: CardSummary[]; finish: "normal" | "holo" | "reverse" | null; action: "favorite" | "watch"; cardQuery: string }
  | { ok: false; reason: "favorite-no-user" }
  | { ok: false; reason: "missing-key" | "rate-limited" | "failed" };

/**
 * Deterministic fallback answer from the card detail alone — no LLM.
 * Used when Gemini times out, so a slow AI call still yields a useful
 * reply (the card + live range + sold median) instead of an error.
 */
export function fallbackAskAnswer(detail: Extract<BotCardDetail, { ok: true }>): string {
  const { card, market, sold } = detail;
  const parts = [`${card.name} — ${card.setName} #${card.number}${card.rarity ? ` · ${card.rarity}` : ""}.`];
  if (!market.configured) {
    parts.push("eBay isn't connected right now, so there are no live listings to check.");
  } else if (market.count === 0 || market.min == null || market.max == null) {
    parts.push("No live eBay listings right now.");
  } else {
    const range = market.min === market.max ? money(market.min, "USD") : `${money(market.min, "USD")} – ${money(market.max, "USD")}`;
    parts.push(`Live eBay: ${market.count} listing${market.count === 1 ? "" : "s"}, ${range}.`);
  }
  if (sold) {
    parts.push(`Recent sales: median ${money(sold.medianCents / 100, "USD")} across ${sold.saleCount} sale${sold.saleCount === 1 ? "" : "s"}.`);
  } else {
    parts.push("No recent sold data on file.");
  }
  return parts.join(" ");
}

/**
 * /ask for an already-resolved card: fetch the card detail (prints,
 * market, solds — same no-extra-credits pattern as /card), build the
 * grounded prompt, and ask Gemini. PSA questions never reach this
 * function — runAsk filters them first. The Gemini call is
 * deadline-bounded: on timeout the answer degrades to the
 * deterministic data summary instead of leaving the user on
 * "Thinking" (2026-12-21 /ask hang).
 */
export async function runAskForCard(
  card: PublicCard,
  finish: "normal" | "holo" | "reverse" | null,
  question: string,
  deps: AskDeps = {},
): Promise<BotAskResult> {
  const started = Date.now();
  const detail = await runCardDetailForCard(card, finish);
  const ask = deps.ask ?? generateAnswer;
  let result: GeminiResult;
  try {
    result = await withTimeout(ask(buildAskPrompt(question, detail)), BOT_STAGE_TIMEOUT_MS, "gemini");
  } catch (error) {
    if (error instanceof TimeoutError) {
      console.error("[discord-bot] gemini timed out, degrading to data summary", { card: card.id, elapsedMs: Date.now() - started });
      return { ok: true, question, card: cardSummary(card), detail, answer: fallbackAskAnswer(detail), degraded: true };
    }
    throw error;
  }
  logStep("gemini done", card.id, started);
  if (!result.ok) return { ok: false, reason: result.reason };
  return { ok: true, question, card: cardSummary(card), detail, answer: result.text };
}

/**
 * /ask for a free-text question: PSA questions get the deterministic
 * bypass (no LLM call); favorite intents ("favorite X", "watch X",
 * "add X to my wishlist") are carried out deterministically too —
 * resolve the card, favorite it, no Gemini call at all (spec §10
 * middle step). Everything else resolves the card in the question
 * through the same resolver /card uses, then answers from Charsi's
 * own data. Throws RangeError for multi-line input over the
 * resolver's line cap — the caller turns that into "keep it to one
 * question".
 */
export async function runAsk(question: string, deps: AskDeps = {}): Promise<BotAskResult> {
  const psaKind = detectPsaQuestion(question);
  if (psaKind) return { ok: false, reason: "psa", psaKind };
  const intent = detectFavoriteIntent(question);
  if (intent) {
    if (!deps.userId) return { ok: false, reason: "favorite-no-user" };
    const resolved = resolveCardQuery(intent.cardQuery);
    if (!resolved.card) {
      return {
        ok: false,
        reason: "favorite-ambiguous",
        alternatives: resolved.alternatives.map(cardSummary),
        finish: resolved.finish,
        action: intent.action,
        cardQuery: intent.cardQuery,
      };
    }
    const grade = gradeFromQuery(intent.cardQuery, null);
    const card = cardSummary(resolved.card);
    const detail = await runCardDetailForCard(resolved.card, resolved.finish);
    const watchStore = deps.watchStore ?? defaultWatchStore;
    const alertStore = deps.alertStore ?? defaultAlertStore;
    if (intent.action === "watch") {
      const watched = await watchCard(watchStore, alertStore, deps.userId, card, grade, null);
      const answer = watchConfirmation(watched.label, card.name, watched.already, watched.alertsOn);
      return { ok: true, question, card, detail, answer, favoriteAction: "watch" };
    }
    const favorited = await favoriteCard(watchStore, deps.userId, card, grade);
    const answer = favoriteConfirmation(favorited.label, card.name, favorited.already);
    return { ok: true, question, card, detail, answer, favoriteAction: "favorite" };
  }
  const resolved = resolveCardQuery(cardQueryFromQuestion(question));
  if (!resolved.card) {
    return {
      ok: false,
      reason: resolved.status === "ambiguous" ? "ambiguous" : "unmatched",
      alternatives: resolved.alternatives.map(cardSummary),
      finish: resolved.finish,
    };
  }
  return runAskForCard(resolved.card, resolved.finish, question, deps);
}

/** The catalog card behind a summary, for the interaction handler's follow-ups. */
export function publicCardForSummary(catalogCardId: string): PublicCard | null {
  const catalog = getCatalog();
  const raw = catalog.cards.find((card) => card.id === catalogCardId);
  return raw ? toPublic(catalog, raw) : null;
}
