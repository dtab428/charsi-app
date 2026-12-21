import { getCatalog, toPublic } from "./catalog";
import { marketFor } from "./ebay";
import { generateAnswer, type GeminiResult } from "./gemini";
import { ebaySearchUrl } from "./links";
import { gradesInTitle, type GradeAsk } from "./listing-match";
import { getLatestSold } from "./price-history";
import { quotesFor } from "./prices";
import { printKey, printsForCard, type Print } from "./prints";
import { cardHref } from "./printing";
import { resolveText } from "./resolve";
import type { Listing, PublicCard } from "./types";

/**
 * Discord bot command logic (slice 2: /listings + /card). Server-only:
 * the interaction handler and the /api/bot/* routes both call these —
 * no card logic lives in the Discord transport layer, and no Discord
 * type appears here. eBay work goes through marketFor, the same lanes
 * the card page uses, so the 8-minute lane cache is the bot's cache
 * (spec §3: 5–15 min).
 */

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

/** The prints the price feed reports for one card. A feed failure degrades to no prints — never fails a /card answer. */
async function printsForBotCard(card: PublicCard): Promise<Print[]> {
  try {
    const quotes = await quotesFor([card.id]);
    const quote = quotes[card.id];
    return quote ? printsForCard(card.id, quote.variants) : [];
  } catch {
    return [];
  }
}

/** Count + price range across both eBay lanes, scoped to the requested finish. Prices are USD; unpriced rows don't move the range. */
async function summarizeMarketForCard(card: PublicCard, finish: "normal" | "holo" | "reverse" | null): Promise<CardMarketSummary> {
  const printing = finish === "holo" || finish === "reverse" ? finish : null;
  const market = await marketFor([{ card, printing }]);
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

/** Full /card detail for an already-resolved card. Market + sold lookups run in parallel; either failing degrades to an empty summary, never to a failed answer. */
export async function runCardDetailForCard(card: PublicCard, finish: "normal" | "holo" | "reverse" | null): Promise<Extract<BotCardDetail, { ok: true }>> {
  const prints = await printsForBotCard(card);
  const requestedPrint = finish ? (prints.find((print) => print.finish === finish && print.edition == null) ?? prints.find((print) => print.finish === finish) ?? null) : null;
  const [market, sold] = await Promise.all([
    summarizeMarketForCard(card, finish).catch((): CardMarketSummary => ({ configured: false, count: 0, min: null, max: null, searchUrl: "" })),
    soldSummaryForCard(card, prints, finish).catch((): CardSoldSummary | null => null),
  ]);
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
};

export type BotAskResult =
  | { ok: true; question: string; card: CardSummary; detail: Extract<BotCardDetail, { ok: true }>; answer: string }
  | { ok: false; reason: "ambiguous" | "unmatched"; alternatives: CardSummary[]; finish: "normal" | "holo" | "reverse" | null }
  | { ok: false; reason: "psa"; psaKind: PsaQuestionKind }
  | { ok: false; reason: "missing-key" | "rate-limited" | "failed" };

/**
 * /ask for an already-resolved card: fetch the card detail (prints,
 * market, solds — same no-extra-credits pattern as /card), build the
 * grounded prompt, and ask Gemini. PSA questions never reach this
 * function — runAsk filters them first.
 */
export async function runAskForCard(
  card: PublicCard,
  finish: "normal" | "holo" | "reverse" | null,
  question: string,
  deps: AskDeps = {},
): Promise<BotAskResult> {
  const detail = await runCardDetailForCard(card, finish);
  const ask = deps.ask ?? generateAnswer;
  const result = await ask(buildAskPrompt(question, detail));
  if (!result.ok) return { ok: false, reason: result.reason };
  return { ok: true, question, card: cardSummary(card), detail, answer: result.text };
}

/**
 * /ask for a free-text question: PSA questions get the deterministic
 * bypass (no LLM call); everything else resolves the card in the
 * question through the same resolver /card uses, then answers from
 * Charsi's own data. Throws RangeError for multi-line input over the
 * resolver's line cap — the caller turns that into "keep it to one
 * question".
 */
export async function runAsk(question: string, deps: AskDeps = {}): Promise<BotAskResult> {
  const psaKind = detectPsaQuestion(question);
  if (psaKind) return { ok: false, reason: "psa", psaKind };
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
