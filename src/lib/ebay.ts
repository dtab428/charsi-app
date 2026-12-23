import { editionOf, finishOf } from "./format";
import { editionClause, finishClause, isStarCard, listingMatchesGrade, listingMatchesNumber, listingMatchesPrinting, listingMatchesStar, listingMatchesWear, type GradeAsk } from "./listing-match";
import { asciiWords, affiliateUrl, ebaySearchUrl, searchCardName, searchSetTerm } from "./links";
import type { Wear } from "./wear";
import type { Listing, ListingLane, PublicCard } from "./types";

export type ListingScope = {
  printing?: string | null;
  grade?: GradeAsk | "raw" | null;
  wear?: Wear | null;
};

type Token = { value: string; expires: number };
let token: Token | null = null;
const cache = new Map<string, { at: number; lane: ListingLane }>();
const TTL_MS = 8 * 60 * 1000;

export function ebayConfigured(): boolean {
  return Boolean(process.env.EBAY_CLIENT_ID && process.env.EBAY_CLIENT_SECRET);
}

function ebaySandbox(): boolean {
  const asked = process.env.EBAY_ENV?.trim().toLowerCase();
  if (asked === "sandbox") return true;
  if (asked === "production") return false;
  const id = process.env.EBAY_CLIENT_ID ?? "";
  const secret = process.env.EBAY_CLIENT_SECRET ?? "";
  return id.includes("-SBX-") || secret.startsWith("SBX-");
}

export function ebayApi(): string {
  return ebaySandbox() ? "https://api.sandbox.ebay.com" : "https://api.ebay.com";
}

const SHOWN = 32;

// The BIN lane needs a much bigger cap than auctions. A popular card like
// Karen's Umbreon carries ~120 live Buy It Now copies (eBay's own search
// for the same keywords returns 166 results in the trading-card category,
// almost all Buy It Now), and the lane is newest-first by creation date,
// so a copy first listed ~Nov 25 ranks around #100. 32 cut it even though
// it is still live on eBay (PSA 5, $2,920.95, item 920184465626, verified
// live Dec 22, 1:50pm) — the lane showed 32 Buy It Now rows, the oldest
// ~8 days old. 120 covers the whole live population with headroom; the
// Browse API returns at most 200 rows, so the cap can never outrun the
// payload. Auctions stay at 32: only a handful are ever live, and that
// lane promises ending-soonest, not completeness.
const BIN_SHOWN = 120;

function lane(card: PublicCard, kind: "auction" | "bin", status: ListingLane["status"], listings: Listing[], notice: string | null, scope: ListingScope = {}): ListingLane {
  const printing = scope.printing;
  const grading = scope.grade && scope.grade !== "raw" ? scope.grade : null;
  const finish = finishOf(printing) === "reverse" ? "reverse holo" : finishOf(printing) === "holo" ? "holo" : "";
  return { status, listings, searchUrl: ebaySearchUrl(card, kind, grading, finish, scope.wear ?? null, editionOf(printing)), notice };
}

function searchQuery(card: PublicCard, scope: ListingScope): string {
  // searchCardName swaps the catalog's ★ for the words "Gold Star" — the
  // glyph is then gone before the non-ASCII strip, so no star glyph ever
  // reaches the query. Sellers write the words, not the glyph.
  // The set term is the shared searchSetTerm: "Pokémon Card VS" becomes
  // "Pokemon VS", never "Poke mon Card VS" — a combining accent turned
  // into a space matches no token, and no seller writes "Card".
  const name = asciiWords(searchCardName(card));
  const rawNumber = card.number.trim();
  const digits = rawNumber.replace(/^0+(?=\d)/, "");
  // Nintendo Black Star Promos are numbered 039 on the card, and sellers
  // title them "Black Star Promo" — the catalog set name plus the short
  // number returns nothing from eBay, so search the printed number only,
  // the same shape links.ts already uses for the "Open eBay" link.
  const nintendoPromo = card.setId === "np" && /^\d+$/.test(digits);
  // eBay matches numbers as literal tokens: "091" and "91" are different
  // terms, and sellers write both for the same card ("#091" and "91/141"
  // for Karen's Umbreon) — so no single number term covers both styles,
  // and the stripped form silently drops every copy titled with the
  // printed number. For a number with a leading zero, leave the number
  // out of the query: the name + set terms still narrow the search, and
  // listingMatchesNumber enforces the number with zero-aware regexes.
  // (10,266 of the catalog's cards have a leading-zero number, mostly
  // Japanese.) The Nintendo promo branch above still searches "039".
  const leadingZero = /^\d+$/.test(rawNumber) && digits !== rawNumber;
  // No parentheses anywhere in q: a (39/40, #39) group makes eBay run a
  // strict search with no partial-match fallback, and sellers write #039
  // and never 39/40, so the lane came back empty. Plain terms let eBay
  // relax; the client matchers still enforce the exact number, printing
  // and grade.
  const number = nintendoPromo ? digits.padStart(3, "0") : leadingZero ? "" : /^\d+$/.test(digits) ? `#${digits}` : card.number;
  // A Japanese set name is not a term eBay sellers use — strip it the same
  // way as the name, so a Japanese card searches on its English alias plus
  // number instead of coming back empty. English set names are ASCII, so
  // this is a no-op for them.
  const set = nintendoPromo ? "" : searchSetTerm(card.setName);
  const grade = scope.grade && scope.grade !== "raw" ? `${scope.grade.company} ${scope.grade.grade}` : scope.grade === "raw" ? "-PSA -BGS -CGC -SGC -TAG -graded" : "";
  return ["Pokemon", name, set, number, finishClause(finishOf(scope.printing)), editionClause(editionOf(scope.printing)), grade]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function safeEbayUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return null;
    const hosts = ebaySandbox() ? ["www.ebay.com", "ebay.com", "www.sandbox.ebay.com", "sandbox.ebay.com"] : ["www.ebay.com", "ebay.com"];
    if (!hosts.includes(url.hostname)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** Client-credentials app token for the Browse API, cached until shortly before expiry. Exported for the eBay import, which calls getItemByLegacyId on the same token. */
export async function appToken(): Promise<string | null> {
  const id = process.env.EBAY_CLIENT_ID;
  const secret = process.env.EBAY_CLIENT_SECRET;
  if (!id || !secret) return null;
  if (token && token.expires > Date.now() + 30_000) return token.value;
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    scope: "https://api.ebay.com/oauth/api_scope",
  });
  try {
    const response = await fetch(`${ebayApi()}/identity/v1/oauth2/token`, {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
      headers: {
        authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body,
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as { access_token?: string; expires_in?: number };
    if (!payload.access_token) return null;
    token = { value: payload.access_token, expires: Date.now() + (payload.expires_in ?? 3600) * 1000 };
    return token.value;
  } catch {
    return null;
  }
}

function numberOrNull(value: unknown): number | null {
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(number) ? number : null;
}

type MoneyField = { value?: unknown; currency?: unknown };

function moneyField(value: unknown): { amount: number | null; currency: string | null } {
  if (!value || typeof value !== "object") return { amount: null, currency: null };
  const field = value as MoneyField;
  return {
    amount: numberOrNull(field.value),
    currency: typeof field.currency === "string" ? field.currency : null,
  };
}

// Fixed-price listings carry `price`. Auctions leave `price` empty and put
// the current bid in `currentBidPrice`, including a starting bid with 0 bids.
export function listingAmount(item: { price?: unknown; currentBidPrice?: unknown }): { amount: number | null; currency: string } {
  const ask = moneyField(item.price);
  const bid = moneyField(item.currentBidPrice);
  const chosen = ask.amount != null ? ask : bid;
  return { amount: chosen.amount, currency: chosen.currency ?? "USD" };
}

// eBay's newlyListed sort keys on the ORIGINAL first-listed date, not
// itemCreationDate: a copy first listed Nov 22 and relisted Dec 20 sorts
// at Nov 22 and falls off the lane cap even though it is the newest
// listing by creation date. So the BIN lane re-sorts client-side by
// itemCreationDate descending BEFORE the cap is applied (sortByCreation).
// The auctions lane keeps eBay's endingSoonest order untouched —
// re-sorting it would scramble the ending-soonest promise the feed
// labels it with. Rows without a parseable creation date sort last,
// never first.
function listingsFrom(payload: unknown, card: PublicCard, scope: ListingScope, max: number = SHOWN, sortByCreation = false): Listing[] {
  const root = payload && typeof payload === "object" ? (payload as { itemSummaries?: unknown }) : null;
  if (!root || !Array.isArray(root.itemSummaries)) return [];
  const listings: Listing[] = [];
  const grade = scope.grade ?? null;
  const wear = scope.wear ?? null;
  for (const entry of root.itemSummaries) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const url = safeEbayUrl(item.itemWebUrl);
    const title = typeof item.title === "string" ? item.title.slice(0, 140) : "";
    if (!url || !title) continue;
    // §24: every outbound eBay sale link carries the affiliate tag, the
    // same pattern as the TCGplayer links — tagged here, at the source,
    // so the feed lanes, the Discord /listings embeds and the alert
    // emails all share the same tagged URL instead of each surface
    // tagging (or forgetting to tag) it again. affiliateUrl is a
    // no-op without NEXT_PUBLIC_EBAY_CAMPAIGN_ID, and leaves an
    // already-tagged URL alone, so the feed's own affiliateUrl call
    // stays harmless.
    const taggedUrl = affiliateUrl(url);
    const amount = listingAmount(item);
    const thumb = item.thumbnailImages && Array.isArray(item.thumbnailImages) ? (item.thumbnailImages[0] as { imageUrl?: unknown } | undefined) : undefined;
    const picture = item.image && typeof item.image === "object" ? (item.image as { imageUrl?: unknown }).imageUrl : thumb?.imageUrl;
    const image = typeof picture === "string" && /^https:\/\/i\.ebayimg\.com\//.test(picture) ? picture : null;
    if (/\b(lot|bundle|collection|bulk)\b/i.test(title)) continue;
    // A listing naming a language other than the card's own is a foreign
    // print (a German Rayquaza when the card is English). Japanese cards
    // only exist in Japanese, so "Japanese" in the title is the card
    // itself — dropping it emptied every lane for Karen's Umbreon, whose
    // live listings are all titled "2001 POKEMON JAPANESE VS ...".
    const otherLanguage =
      card.language === "ja"
        ? /\b(italian|german|french|korean|chinese|spanish)\b/i
        : /\b(japanese|japan|italian|german|french|korean|chinese|spanish)\b/i;
    if (otherLanguage.test(title) && !/\benglish\b/i.test(title)) continue;
    if (!listingMatchesNumber(title, card.number, card.printedTotal)) continue;
    if (!listingMatchesStar(title, isStarCard(card))) continue;
    if (!listingMatchesPrinting(title, scope.printing)) continue;
    if (!listingMatchesGrade(title, grade)) continue;
    if (!listingMatchesWear(title, wear)) continue;
    const shipping = Array.isArray(item.shippingOptions) ? (item.shippingOptions[0] as { shippingCost?: { value?: unknown } } | undefined) : undefined;
    const shipValue = numberOrNull(shipping?.shippingCost?.value);
    listings.push({
      title,
      url: taggedUrl,
      image,
      price: amount.amount,
      currency: amount.currency,
      bids: numberOrNull(item.bidCount),
      endsAt: typeof item.itemEndDate === "string" ? item.itemEndDate : null,
      listedAt: typeof item.itemCreationDate === "string" ? item.itemCreationDate : null,
      shipping: shipValue == null ? null : shipValue === 0 ? "Free shipping" : `+${shipValue.toFixed(2)} shipping`,
      condition: typeof item.condition === "string" ? item.condition : null,
      itemId: typeof item.itemId === "string" ? item.itemId : null,
    });
    // With sortByCreation the whole payload must be scanned before the
    // cap: a relisted copy sits late in eBay's order and would be cut by
    // an early break. Without it, the payload order is the lane order,
    // so the cap can stop the scan early as before.
    if (!sortByCreation && listings.length === max) break;
  }
  if (!sortByCreation) return listings;
  const createdAt = (listing: Listing): number => {
    const time = listing.listedAt ? Date.parse(listing.listedAt) : NaN;
    return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY;
  };
  return listings.sort((a, b) => createdAt(b) - createdAt(a)).slice(0, max);
}

function scopeKey(scope: ListingScope): string {
  const grade = !scope.grade ? "all" : scope.grade === "raw" ? "raw" : `${scope.grade.company}${scope.grade.grade}`;
  return `${scope.printing ?? ""}:${grade}:${scope.wear ?? ""}`;
}

async function search(card: PublicCard, kind: "auction" | "bin", scope: ListingScope = {}): Promise<ListingLane> {
  const key = `${kind}:${card.id}:${scopeKey(scope)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.lane;
  const access = await appToken();
  if (!access) {
    return lane(card, kind, "error", [], "eBay didn’t accept the application key.", scope);
  }
  const url = new URL(`${ebayApi()}/buy/browse/v1/item_summary/search`);
  url.searchParams.set("q", searchQuery(card, scope));
  url.searchParams.set("category_ids", "183454");
  url.searchParams.set("limit", "200");
  url.searchParams.set("filter", `buyingOptions:{${kind === "auction" ? "AUCTION" : "FIXED_PRICE"}}`);
  url.searchParams.set("sort", kind === "auction" ? "endingSoonest" : "newlyListed");
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(12_000),
      headers: {
        authorization: `Bearer ${access}`,
        "X-EBAY-C-MARKETPLACE-ID": "EBAY_US",
      },
    });
    if (!response.ok) {
      return lane(card, kind, "error", [], "eBay didn’t return listings.", scope);
    }
    const listings = listingsFrom(await response.json(), card, scope, kind === "bin" ? BIN_SHOWN : SHOWN, kind === "bin");
    const notice = listings.length || !ebaySandbox() ? null : "Sandbox key connected. eBay’s test site has no live Pokémon listings.";
    const result = lane(card, kind, listings.length ? "live" : "empty", listings, notice, scope);
    cache.set(key, { at: Date.now(), lane: result });
    return result;
  } catch {
    return lane(card, kind, "error", [], "eBay didn’t answer in time.", scope);
  }
}

/**
 * Pure: does this eBay row count as new for the alerts window? The
 * creation date must be present and inside `since` — rows without an
 * itemCreationDate are skipped, never assumed new.
 */
export function isFreshEbayListing(listing: Listing, since: Date): boolean {
  if (!listing.listedAt) return false;
  return Date.parse(listing.listedAt) >= since.getTime();
}

export type EbayNewSearch = { ok: boolean; listings: Listing[] };

/**
 * New-listing search for the alerts cron: one Browse API search per
 * favorite, sort=newlyListed, no buyingOptions filter (auctions and
 * buy-it-now come back mixed), no grade filter (favorites carry no
 * grade). The query builder and matchers are the same ones the live
 * lanes use — paren-free query, bare zero-padded numbers, client
 * matchers as the precision layer — so a Rayquaza #039 search stays
 * "Pokemon Rayquaza ex 039 -reverse" and never "39/40".
 *
 * Only rows with an itemCreationDate inside `since` are returned.
 * Returns ok:false (and no listings) when eBay is unconfigured or the
 * call fails, so the caller leaves the favorite unchecked for the next
 * run instead of recording a check that never happened.
 */
export async function searchEbayNew(
  card: PublicCard,
  printing: string | null,
  since: Date,
  grade: GradeAsk | "raw" | null = null,
): Promise<EbayNewSearch> {
  if (!ebayConfigured()) return { ok: false, listings: [] };
  const access = await appToken();
  if (!access) return { ok: false, listings: [] };
  const scope: ListingScope = { printing, grade };
  const url = new URL(`${ebayApi()}/buy/browse/v1/item_summary/search`);
  url.searchParams.set("q", searchQuery(card, scope));
  url.searchParams.set("category_ids", "183454");
  url.searchParams.set("limit", "200");
  url.searchParams.set("sort", "newlyListed");
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(12_000),
      headers: {
        authorization: `Bearer ${access}`,
        "X-EBAY-C-MARKETPLACE-ID": "EBAY_US",
      },
    });
    if (!response.ok) return { ok: false, listings: [] };
    const listings = listingsFrom(await response.json(), card, scope, 200).filter((listing) => isFreshEbayListing(listing, since));
    return { ok: true, listings };
  } catch {
    return { ok: false, listings: [] };
  }
}

export async function marketFor(cards: { card: PublicCard; printing?: string | null; grade?: GradeAsk | "raw" | null; wear?: Wear | null }[]): Promise<{
  configured: boolean;
  sandbox: boolean;
  results: { id: string; printing: string | null; auctions: ListingLane; buyNow: ListingLane }[];
}> {
  if (!ebayConfigured()) {
    return {
      configured: false,
      sandbox: false,
      results: cards.map((entry) => ({
        id: entry.card.id,
        printing: entry.printing ?? null,
        auctions: lane(entry.card, "auction", "unconfigured", [], null, entry),
        buyNow: lane(entry.card, "bin", "unconfigured", [], null, entry),
      })),
    };
  }
  const results: { id: string; printing: string | null; auctions: ListingLane; buyNow: ListingLane }[] = [];
  const queue = [...cards];
  const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
    while (queue.length > 0) {
      const next = queue.shift();
      if (!next) return;
      const scope: ListingScope = { printing: next.printing ?? null, grade: next.grade ?? null, wear: next.wear ?? null };
      const [auctions, buyNow] = await Promise.all([search(next.card, "auction", scope), search(next.card, "bin", scope)]);
      results.push({ id: next.card.id, printing: scope.printing ?? null, auctions, buyNow });
    }
  });
  await Promise.all(workers);
  return { configured: true, sandbox: ebaySandbox(), results };
}
