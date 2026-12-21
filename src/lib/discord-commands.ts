import { getCatalog, toPublic } from "./catalog";
import { marketFor } from "./ebay";
import { ebaySearchUrl } from "./links";
import { gradesInTitle, type GradeAsk } from "./listing-match";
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
  const seen = new Set<string>();
  const deduped = [...lane.auctions.listings, ...lane.buyNow.listings].filter((listing) => {
    const key = listing.itemId ?? listing.url;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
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

/** The catalog card behind a summary, for the interaction handler's follow-ups. */
export function publicCardForSummary(catalogCardId: string): PublicCard | null {
  const catalog = getCatalog();
  const raw = catalog.cards.find((card) => card.id === catalogCardId);
  return raw ? toPublic(catalog, raw) : null;
}
