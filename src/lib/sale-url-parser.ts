import { asCertNumber } from "./cert";
import { getCatalog, type IndexedCatalog } from "./catalog";
import { certCheckSales, type CertCheckDeps } from "./cert-check";
import { cleanEbayTitle } from "./ebay-import";
import { gradeScope } from "./grade-scope";
import { printKey } from "./prints";
import { printSlugFor } from "./reddit-import";
import { resolveText } from "./resolve";
import { junkFlagsForTitle, type CanonicalSale } from "./sales-adapters";
import { storeCanonicalSales, type StoredSaleCounts } from "./sales-ingest";

/**
 * Card-sale URL parser + log-every-sale-seen (slice 3b, Dan Dec 25
 * ~6:05pm): anytime the site or the Discord bot SEES a sale link —
 * pasted on the site, or posted in a Discord trade channel — parse
 * it into a canonical sale and log it into price_sales through the
 * single funnel (storeCanonicalSales, provenance 'collector'), so
 * the (source, source_item_id) dedupe applies and the same sale seen
 * twice lands as one row.
 *
 * Sources: eBay, Fanatics Collect, Goldin, Heritage Auctions, Alt.
 * No new keys, no paid feed: the page itself is the source of truth.
 * A URL that is not a recognizable completed sale is rejected with
 * a reason, never stored as a guess. Nothing is ever invented: a
 * missing cert, price, or date stays missing — and a missing price
 * or date rejects the sale outright, the way the sealed ingest
 * refuses a sale without all three (link + price + date).
 *
 * Two hard limits, both from the sources, stated plainly:
 * - eBay's Browse API 404s on ENDED listings, so a sold eBay item
 *   cannot be read through the official API — the parser reads the
 *   public sold page instead, and eBay bot-walls server fetches, so
 *   an eBay paste often needs the caller to supply price + date
 *   (the overrides) the way the sealed ingest already does.
 * - Heritage shows realized prices only to signed-in members, so a
 *   Heritage lot page usually carries no readable price and rejects
 *   as "no sold price" — the overrides are the way in there too.
 *
 * The page fetch is ONE GET per link, 10s cap, redirects refused.
 * The Discord hook caps at 2 sale URLs per message so one chatty
 * post can never eat the pull's time budget.
 */

export type SaleUrlSource = "ebay" | "goldin" | "fanatics" | "heritage" | "alt";

const SALE_URL_HOSTS: { source: SaleUrlSource; host: RegExp }[] = [
  { source: "ebay", host: /^(?:www\.|sandbox\.)?ebay\.[a-z]{2,}(?:\.[a-z]{2,})?$/i },
  { source: "goldin", host: /^(?:www\.)?goldin\.co$/i },
  { source: "fanatics", host: /^(?:www\.)?fanaticscollect\.com$/i },
  { source: "heritage", host: /^(?:www\.)?ha\.com$/i },
  { source: "alt", host: /^(?:www\.)?alt\.xyz$/i },
];

export type IdentifiedSaleUrl = {
  source: SaleUrlSource;
  /** Marketplace-native id for the (source, source_item_id) dedupe. */
  sourceItemId: string;
  /** Dedupe key in price_sales: source-prefixed, never bare. */
  itemId: string;
  sourceUrl: string;
};

export type SaleUrlIdentification = { ok: true; url: IdentifiedSaleUrl } | { ok: false; reason: string };

const EBAY_ITEM_PATH = /^\/itm\/(?:[^/?#]+\/)?(\d+)(?:[/?#]|$)/;
const GOLDIN_ITEM_PATH = /^\/item\/([a-z0-9][a-z0-9-]{2,})(?:[/?#]|$)/i;
const HERITAGE_ITEM_PATH = /^\/itm\/.*\/a\/([0-9]+-[0-9]+)(?:\.s)?(?:[/?#]|$)/i;
const ALT_ITEM_PATH = /^\/(?:auctions?|items?|listings?|lots?)\/([a-z0-9][a-z0-9-]{2,})(?:[/?#]|$)/i;
const FANATICS_ITEM_PATH = /^\/(?:item|lot|lots|auctions?\/[^/?#]+\/lots?)\/([a-z0-9][a-z0-9-]{2,})(?:[/?#]|$)/i;

/** Pure: the last path segment, when it looks like an id rather than a word. */
function lastPathSegment(pathname: string): string | null {
  const segments = pathname.split("/").filter(Boolean);
  const last = segments[segments.length - 1] ?? null;
  if (!last || /^(search|browse|category|auctions|items|listings|lots|marketplace|shop|store)$/i.test(last)) return null;
  return last;
}

/**
 * Pure: identify a sale URL by host + path, or reject it with a
 * reason. This is URL-shape only — it cannot tell a live eBay
 * listing from a sold one (same /itm/ shape), so sold-ness is the
 * page extractor's job, never this function's. A search page, a
 * category, a homepage, or a host outside the five sources is not
 * a sale link, however plausible it looks.
 */
export function identifySaleUrl(rawUrl: string): SaleUrlIdentification {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { ok: false, reason: "Paste a sale link." };
  let parsed: URL;
  try {
    parsed = new URL(/^[a-z]+:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return { ok: false, reason: "That isn't a link I can open." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "That isn't a web link." };
  }
  const entry = SALE_URL_HOSTS.find((candidate) => candidate.host.test(parsed.hostname));
  if (!entry) {
    return { ok: false, reason: "That link isn't from eBay, Fanatics Collect, Goldin, Heritage, or Alt." };
  }
  const source = entry.source;
  const path = parsed.pathname;
  let sourceItemId: string | null = null;
  if (source === "ebay") {
    sourceItemId = EBAY_ITEM_PATH.exec(path)?.[1] ?? null;
    if (!sourceItemId) return { ok: false, reason: "That's not an eBay item link — paste the link to the sold item itself, not a search or a category." };
  } else if (source === "goldin") {
    sourceItemId = GOLDIN_ITEM_PATH.exec(path)?.[1] ?? null;
    if (!sourceItemId) return { ok: false, reason: "That's not a Goldin lot link — paste the link to the lot itself, not an auction list." };
  } else if (source === "heritage") {
    sourceItemId = HERITAGE_ITEM_PATH.exec(path)?.[1] ?? null;
    if (!sourceItemId) return { ok: false, reason: "That's not a Heritage lot link — paste the link to the lot itself, not a search or an auction list." };
  } else if (source === "alt") {
    sourceItemId = ALT_ITEM_PATH.exec(path)?.[1] ?? null;
    if (!sourceItemId) return { ok: false, reason: "That's not an Alt sale link — paste the link to the sale itself, not a browse page." };
  } else {
    sourceItemId = FANATICS_ITEM_PATH.exec(path)?.[1] ?? lastPathSegment(path);
    if (!sourceItemId) return { ok: false, reason: "That's not a Fanatics Collect lot link — paste the link to the lot itself, not a search or a list." };
  }
  return {
    ok: true,
    url: { source, sourceItemId, itemId: `${source}:${sourceItemId}`, sourceUrl: trimmed },
  };
}

/** Pure: every https?:// URL token in a block of text, deduped, in order. */
export function extractSaleUrls(text: string): string[] {
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const match of text.matchAll(/https?:\/\/[^\s<>"')\]]+/gi)) {
    const url = match[0].replace(/[.,;:!?]+$/, "");
    if (!seen.has(url)) {
      seen.add(url);
      urls.push(url);
    }
  }
  return urls;
}

export type SalePageFacts = {
  title: string | null;
  /** All-in price in cents (what the buyer paid, premium included), or null when the page publishes none. */
  priceCents: number | null;
  /** ISO date/time the sale closed, or null when the page publishes none. */
  soldAt: string | null;
  bidCount: number | null;
  /** The page reads as a completed sale (a "sold" marker), not a live listing. */
  soldEvidence: boolean;
};

function dollarsToCents(text: string | null | undefined): number | null {
  if (!text) return null;
  const dollars = Number(text.replace(/,/g, ""));
  if (!Number.isFinite(dollars) || dollars < 0.5 || dollars > 100_000) return null;
  return Math.round(dollars * 100);
}

function parseSaleDate(text: string | null | undefined): string | null {
  if (!text) return null;
  const parsed = Date.parse(text.trim());
  if (!Number.isFinite(parsed)) return null;
  const date = new Date(parsed);
  if (date.getTime() > Date.now() + 24 * 60 * 60 * 1000) return null;
  return date.toISOString();
}

/** Strip tags to readable text, keeping the words the price/date patterns read. */
function textOf(html: string): string {
  return html
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function jsonLdBlocks(html: string): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [];
  for (const match of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const parsed = JSON.parse(match[1] ?? "") as unknown;
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const entry of list) {
        if (entry && typeof entry === "object") blocks.push(entry as Record<string, unknown>);
      }
    } catch {
      // A malformed JSON-LD block is not a sale — skip it.
    }
  }
  return blocks;
}

function jsonLdPrice(blocks: Record<string, unknown>[]): number | null {
  for (const block of blocks) {
    const offers = block.offers;
    const offerList = Array.isArray(offers) ? offers : offers && typeof offers === "object" ? [offers] : [];
    for (const offer of offerList) {
      if (!offer || typeof offer !== "object") continue;
      const record = offer as Record<string, unknown>;
      const currency = typeof record.priceCurrency === "string" ? record.priceCurrency.trim().toUpperCase() : "";
      if (currency && currency !== "USD") continue;
      if (typeof record.price === "number") return dollarsToCents(String(record.price));
      if (typeof record.price === "string") return dollarsToCents(record.price);
    }
    if (typeof block.price === "number") return dollarsToCents(String(block.price));
    if (typeof block.price === "string") return dollarsToCents(block.price);
  }
  return null;
}

function jsonLdTitle(blocks: Record<string, unknown>[]): string | null {
  for (const block of blocks) {
    if (typeof block.name === "string" && block.name.trim()) return block.name.trim();
  }
  return null;
}

/** The date patterns auction-house and eBay sold pages actually print ("Sold on Dec 12, 2026", "Lot closed Nov 29, 2026"). */
const DATE_PATTERNS = [
  /\bsold on\s+([A-Z][a-z]+ \d{1,2}, \d{4})/i,
  /\bended\s+([A-Z][a-z]+ \d{1,2}, \d{4})/i,
  /\b(?:lot\s+)?closed\s+([A-Z][a-z]+ \d{1,2}, \d{4})/i,
  /\bsale date\s*:?\s*([A-Z][a-z]+ \d{1,2}, \d{4})/i,
  /\bdate sold\s*:?\s*([A-Z][a-z]+ \d{1,2}, \d{4})/i,
  /\b([A-Z][a-z]+ \d{1,2}, \d{4})\s*(?:\||·|-)\s*(?:sold|ended|closed)/i,
];

/** The price labels a closed sale prints — always the all-in figure (price realized / with buyer's premium / sold for), never the hammer alone. */
const PRICE_PATTERNS = [
  /\bprice realized\s*:?\s*(?:US\s*)?\$\s?([\d,]+(?:\.\d{1,2})?)/i,
  /\bfinal sale price\s*:?\s*(?:US\s*)?\$\s?([\d,]+(?:\.\d{1,2})?)/i,
  /\bsold for\s*:?\s*(?:US\s*)?\$\s?([\d,]+(?:\.\d{1,2})?)/i,
  /\bwith buyer'?s premium\s*:?\s*(?:US\s*)?\$\s?([\d,]+(?:\.\d{1,2})?)/i,
  /\btotal price\s*:?\s*(?:US\s*)?\$\s?([\d,]+(?:\.\d{1,2})?)/i,
];

const SOLD_MARKERS = /\b(sold for|sold on|this listing (has )?ended|price realized|final sale price|lot closed|sale closed|winning bid)\b/i;

/**
 * Pure: read a sale page's HTML into the facts the canonical sale
 * needs. JSON-LD first (the page's own structured data), then the
 * labelled prices and dates the houses and eBay print on a closed
 * sale. A live listing has no sold marker and no realized price, so
 * it reads as soldEvidence false with no price — the caller rejects
 * it rather than logging a live price as a sale. A hammer-only page
 * (a winning bid with no premium-inclusive figure) yields no price:
 * the all-in is never backed out of a premium rate by guessing.
 */
export function extractSalePageFacts(html: string, _source: SaleUrlSource): SalePageFacts {
  if (!html) return { title: null, priceCents: null, soldAt: null, bidCount: null, soldEvidence: false };
  const blocks = jsonLdBlocks(html);
  const text = textOf(html);
  const ogTitle = /<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i.exec(html)?.[1] ?? null;
  const titleTag = /<title[^>]*>([^<]+)<\/title>/i.exec(html)?.[1] ?? null;
  const rawTitle = jsonLdTitle(blocks) ?? ogTitle ?? titleTag;
  const title = rawTitle
    ? rawTitle
        .split(/\s*[|–—-]\s*(?:eBay|Goldin|Fanatics Collect|Heritage Auctions|Alt)\b/i)[0]
        ?.trim() || null
    : null;
  let priceCents = jsonLdPrice(blocks);
  if (priceCents == null) {
    for (const pattern of PRICE_PATTERNS) {
      const cents = dollarsToCents(pattern.exec(text)?.[1]);
      if (cents != null) {
        priceCents = cents;
        break;
      }
    }
  }
  let soldAt: string | null = null;
  for (const pattern of DATE_PATTERNS) {
    const parsed = parseSaleDate(pattern.exec(text)?.[1]);
    if (parsed) {
      soldAt = parsed;
      break;
    }
  }
  const bidCount = /(\d[\d,]*)\s*bids?\b/i.exec(text)?.[1]
    ? Number(/(\d[\d,]*)\s*bids?\b/i.exec(text)?.[1]?.replace(/,/g, ""))
    : null;
  return {
    title,
    priceCents,
    soldAt,
    bidCount: Number.isFinite(bidCount) && (bidCount ?? 0) > 0 ? bidCount : null,
    soldEvidence: SOLD_MARKERS.test(text),
  };
}

/** A cert number as printed beside a grade ("Cert #12345678", "PSA 8 — 41085631", "Certification Number: 1234567890"). */
const CERT_PATTERNS = [
  /\bcert(?:ification)?(?:\s*(?:no|number|#))?\s*[:#]?\s*(\d{7,10})\b/i,
  /\b(?:PSA|BGS|CGC|SGC|TAG)\s+\d+(?:\.\d+)?\s*[—–-]?\s*#?\s*(\d{7,10})\b/i,
];

export function certFromTitle(title: string, company: string | null): string | null {
  for (const pattern of CERT_PATTERNS) {
    const raw = pattern.exec(title)?.[1];
    if (!raw) continue;
    if (company) {
      const checked = asCertNumber(raw, company);
      if (checked) return checked;
      continue;
    }
    return raw;
  }
  return null;
}

export type SaleUrlOverrides = {
  /** All-in price in cents — the way in when the page won't give it up (eBay walls, Heritage sign-in). */
  priceCents?: number;
  /** ISO date/time the sale closed. */
  soldAt?: string;
  /** The sale's title, when the page title is missing or wrong. */
  title?: string;
  /** The catalog card id, when the caller already knows the card. */
  cardId?: string;
  printSlug?: string;
  grader?: string;
  grade?: string;
  certNumber?: string;
};

export type SaleUrlParseDeps = {
  catalog?: IndexedCatalog;
  /** Override for tests — defaults to a live GET of the sale page. */
  fetchImpl?: typeof fetch;
  overrides?: SaleUrlOverrides;
};

export type ParsedCardSale = {
  sale: CanonicalSale;
  cardId: string;
  printSlug: string;
  scope: string;
  source: SaleUrlSource;
};

export type SaleUrlParseResult = { ok: true; parsed: ParsedCardSale } | { ok: false; reason: string; source?: SaleUrlSource };

export type PageFetch = (url: string) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

/** The real page fetch: one GET, 10s cap, redirects refused, a plain browser-ish UA. A wall or failure answers ok:false, never throws. */
export async function fetchSalePage(url: string): Promise<{ ok: boolean; status: number; text: () => Promise<string> }> {
  try {
    const response = await fetch(url, {
      headers: { "user-agent": "Charsi/1.0 (sales ingest)", accept: "text/html,application/xhtml+xml" },
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    });
    return { ok: response.ok, status: response.status, text: () => response.text() };
  } catch {
    return { ok: false, status: 0, text: async () => "" };
  }
}

function asPositiveCents(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0 || value > 100_000 * 100) return null;
  return value;
}

function asSoldAt(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  return parseSaleDate(value);
}

/**
 * Parse one sale URL into a canonical sale, ready for the funnel.
 * The URL identifies the source + item; the page (or the caller's
 * overrides, when the page won't give it up) supplies the price,
 * the date, and the title the card is resolved from. Every failure
 * is a rejection with a reason — a live listing, a page with no
 * price, a page with no date, a title naming no card in the catalog.
 * Never invents a cert, a price, or a date.
 */
export async function parseCardSaleUrl(rawUrl: string, deps: SaleUrlParseDeps = {}): Promise<SaleUrlParseResult> {
  const identified = identifySaleUrl(rawUrl);
  if (!identified.ok) return { ok: false, reason: identified.reason };
  const { source, sourceItemId, itemId, sourceUrl } = identified.url;
  const catalog = deps.catalog ?? getCatalog();
  const overrides = deps.overrides ?? {};
  const overridePrice = asPositiveCents(overrides.priceCents);
  const overrideSoldAt = asSoldAt(overrides.soldAt);
  const overrideTitle = typeof overrides.title === "string" && overrides.title.trim() ? overrides.title.trim().slice(0, 300) : null;

  // The caller already knows everything the page would say: no fetch.
  const hasEverything = overridePrice != null && overrideSoldAt != null && (overrideTitle != null || overrides.cardId != null);
  let facts: SalePageFacts = { title: null, priceCents: null, soldAt: null, bidCount: null, soldEvidence: false };
  if (!hasEverything) {
    const fetchPage: PageFetch = deps.fetchImpl
      ? async (url) => {
          const response = await deps.fetchImpl!(url, {
            headers: { "user-agent": "Charsi/1.0 (sales ingest)", accept: "text/html,application/xhtml+xml" },
            signal: AbortSignal.timeout(10_000),
            redirect: "error",
          });
          return { ok: response.ok, status: response.status, text: () => response.text() };
        }
      : fetchSalePage;
    const page = await fetchPage(sourceUrl).catch(() => ({ ok: false, status: 0, text: async () => "" }));
    if (!page.ok) {
      return {
        ok: false,
        reason:
          page.status > 0
            ? `Couldn't read that ${source} page (HTTP ${page.status}) — paste the price and sale date with the link instead.`
            : `Couldn't reach that ${source} page — paste the price and sale date with the link instead.`,
        source,
      };
    }
    const html = await page.text().catch(() => "");
    facts = extractSalePageFacts(html, source);
    if (!facts.soldEvidence && overridePrice == null) {
      return { ok: false, reason: "That page doesn't look like a completed sale — paste the link to the sold item, not a live listing.", source };
    }
  }

  const priceCents = overridePrice ?? facts.priceCents;
  if (priceCents == null) {
    return { ok: false, reason: "That page shows no sold price — paste the price with the link instead.", source };
  }
  const soldAt = overrideSoldAt ?? facts.soldAt;
  if (soldAt == null) {
    return { ok: false, reason: "That page shows no sale date — paste the sale date with the link instead.", source };
  }
  const title = overrideTitle ?? facts.title;
  let cardId: string | null = null;
  let printSlug = "normal";
  let grader: string | null = null;
  let grade: string | null = null;
  if (typeof overrides.cardId === "string" && overrides.cardId) {
    const card = catalog.cards.find((entry) => entry.id === overrides.cardId);
    if (!card) return { ok: false, reason: "That card isn't in the catalog.", source };
    cardId = card.id;
    printSlug = typeof overrides.printSlug === "string" && overrides.printSlug ? overrides.printSlug : "normal";
    grader = typeof overrides.grader === "string" && overrides.grader.trim() ? overrides.grader.trim().toUpperCase() : null;
    grade = typeof overrides.grade === "string" && overrides.grade.trim() ? overrides.grade.trim() : null;
  } else {
    if (!title) return { ok: false, reason: "That page has no title to identify the card — paste the card with the link instead.", source };
    const cleaned = cleanEbayTitle(title);
    let resolved: ReturnType<typeof resolveText> = [];
    try {
      resolved = resolveText(catalog, cleaned);
    } catch {
      resolved = [];
    }
    const match = resolved.find((item) => item.card && (item.status === "matched" || item.confidence >= 0.72));
    if (!match?.card) {
      return { ok: false, reason: "Couldn't identify the card from that page's title — paste the card with the link instead.", source };
    }
    cardId = match.card.id;
    printSlug = printSlugFor(match);
    grader = match.grading?.company ?? null;
    grade = match.grading?.grade ?? null;
  }
  const isGraded = grader != null && grade != null;
  const certNumber =
    typeof overrides.certNumber === "string" && overrides.certNumber.trim()
      ? (asCertNumber(overrides.certNumber.trim(), grader ?? "") ?? overrides.certNumber.trim())
      : title
        ? certFromTitle(title, grader)
        : null;
  const sale: CanonicalSale = {
    itemId,
    source,
    saleType: source === "ebay" ? "sold" : "AUCTION",
    hammerPriceCents: null,
    buyerPremiumCents: null,
    allInPriceCents: priceCents,
    isGraded,
    grader: isGraded ? grader : null,
    grade: isGraded ? grade : null,
    conditionRaw: null,
    certNumber: isGraded ? certNumber : null,
    certMissing: isGraded && certNumber == null,
    bidCount: facts.bidCount,
    soldAt,
    sourceUrl,
    listingTitleRaw: title ?? "",
    flags: title ? junkFlagsForTitle(title) : [],
    tier: null,
    venue: null,
    paymentStatus: null,
    paymentConfirmed: null,
    isEstimate: false,
    verified: false,
    provenance: "collector",
  };
  return {
    ok: true,
    parsed: {
      sale,
      cardId,
      printSlug,
      scope: gradeScope(isGraded && grader && grade ? { company: grader, grade } : null),
      source,
    },
  };
}

export type LogSaleSeenDeps = SaleUrlParseDeps & {
  /** Override for tests — defaults to the live cert check. */
  certDeps?: CertCheckDeps;
  /** Override for tests — defaults to the real funnel. */
  store?: typeof storeCanonicalSales;
};

export type LogSaleSeenResult =
  | { ok: true; stored: number; dropped: number; duplicate: boolean; source: SaleUrlSource; cardId: string; printSlug: string; scope: string; priceCents: number; soldAt: string }
  | { ok: false; reason: string; source?: SaleUrlSource };

/**
 * Log one seen sale URL into price_sales through the single funnel.
 * Parse → cert check (a grade mismatch is thrown out, §34.3) →
 * storeCanonicalSales (dedupe by (source, source_item_id), watchers
 * pinged on a new row by the store itself). A duplicate link stores
 * 0 and reports duplicate:true — logging the same sale twice is a
 * no-op, never a double count. Never throws for a bad link or a
 * store failure: a rejection is a reason, and a store failure is
 * reported as one.
 */
export async function logSaleSeenFromUrl(rawUrl: string, deps: LogSaleSeenDeps = {}): Promise<LogSaleSeenResult> {
  const parsed = await parseCardSaleUrl(rawUrl, deps);
  if (!parsed.ok) return { ok: false, reason: parsed.reason, source: parsed.source };
  const { sale, cardId, printSlug, scope, source } = parsed.parsed;
  const checked = await certCheckSales([sale], deps.certDeps ?? {}).catch(() => ({
    kept: [sale],
    dropped: 0,
    verified: 0,
    uncerted: 0,
    unverified: 0,
  }));
  if (checked.kept.length === 0) {
    return { ok: false, reason: "The cert on that sale doesn't match its grade — not logged.", source };
  }
  const store = deps.store ?? storeCanonicalSales;
  let stored: StoredSaleCounts;
  try {
    stored = await store(printKey(cardId, printSlug), scope, cardId, checked.kept);
  } catch {
    return { ok: false, reason: "Couldn't save that sale — the sales database didn't answer.", source };
  }
  return {
    ok: true,
    stored: stored.stored,
    dropped: stored.dropped + checked.dropped,
    duplicate: stored.stored === 0,
    source,
    cardId,
    printSlug,
    scope,
    priceCents: sale.allInPriceCents ?? 0,
    soldAt: sale.soldAt ?? "",
  };
}

/** At most this many sale URLs per Discord message — one chatty post never eats the pull's time budget. */
export const MAX_SALE_URLS_PER_MESSAGE = 2;

export type LogSaleSeenFn = typeof logSaleSeenFromUrl;

/**
 * The Discord bot hook's scan: every sale URL in a message gets
 * logged, best-effort, one at a time. A link that isn't a sale, a
 * page that won't read, a duplicate — all skip silently. Returns
 * how many NEW rows landed. Never throws.
 */
export async function logSaleUrlsFromText(
  text: string,
  catalog: IndexedCatalog,
  logFn: LogSaleSeenFn = logSaleSeenFromUrl,
  maxUrls: number = MAX_SALE_URLS_PER_MESSAGE,
): Promise<number> {
  let logged = 0;
  const candidates = extractSaleUrls(text)
    .filter((url) => identifySaleUrl(url).ok)
    .slice(0, maxUrls);
  for (const url of candidates) {
    try {
      const result = await logFn(url, { catalog });
      if (result.ok && result.stored > 0) logged += result.stored;
    } catch {
      // One bad link never fails the message.
    }
  }
  return logged;
}
