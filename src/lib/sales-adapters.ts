import { recordApiUsage } from "./api-usage";
import { buildSoldQuery, type SoldGrade } from "./soldcomps";
import type { PublicCard } from "./types";

/**
 * Sales-data adapters (slice 18, spec §18.3 + §19.3 + §20): Goldin,
 * Fanatics Collect and Heritage Auctions as sold-data sources, plus
 * Charsi's own confirmed sales as a first-class comp source
 * (`charsi_internal`).
 *
 * The live routes are the keys Charsi already holds — no new account,
 * no paid tier, no new env var:
 *
 * - Goldin + Fanatics Collect: CompsAPI `GET /v1/sold?source=goldin`
 *   / `?source=fanatics` (COMPSAPI_KEY, same key and headers as
 *   compsapi.ts). Every plan, Free included, reads every source; the
 *   Free plan is 100 requests/month, shared with /popcount, so the
 *   import cron (src/lib/sales-ingest.ts) fetches at most one series
 *   per run. Goldin rows carry `price` = hammer (excl. premium) with
 *   `price_paid` = all-in beside it; Fanatics rows carry `price` =
 *   what the buyer paid (hammer + 20% premium) with
 *   `raw.hammer_price` / `raw.price_incl_bp` beside it.
 * - Heritage Auctions: ReefAPI 130point `POST /130point/v1/search`
 *   with `marketplace: "heritage"` (REEFAPI_KEY, same key and envelope
 *   as reefapi.ts; 5 credits/call from the shared 1,000-credit free
 *   pool). Heritage's own endpoint has NO realized prices — ha.com
 *   shows them only to signed-in members, so its `sold_price_usd` is
 *   always null — and 130point is the route that actually publishes
 *   Heritage sold prices (all-in, buyer's premium included). Grade is
 *   read from the title; 130point publishes no certificate numbers,
 *   so Heritage rows are always uncerted.
 *
 * All network lives in this one module so tests can stub the fetch.
 * A missing key answers { configured: false } instead of throwing,
 * and a failed call answers with empty sales — one bad house never
 * fails a whole cron run. Nothing here ever invents a cert number:
 * a sale without one records with certNumber null and certMissing
 * true (Goldin rows are always uncerted — CompsAPI documents
 * `authenticity.cert_number` as null on every Goldin row).
 */

export type SaleSource = "ebay" | "soldcomps" | "goldin" | "fanatics" | "heritage" | "alt" | "charsi_internal" | "reddit" | "instagram" | "x" | "facebook";

/** Auction tier, Goldin-style. Fanatics uses the same words in upper case. */
export type AuctionTier = "Weekly" | "Elite" | "Thematic" | "Fixed_Price" | "Monthly" | "Premier" | null;

/**
 * Canonical sale record — the target schema from spec §19.3, mapped
 * onto price_sales (migration 025). `cardCatalogId` / print matching
 * happens at ingest time; the adapters only normalize what the house
 * published. `isGraded` is explicit because the comp engine must
 * never average a raw copy with a graded slab (§19.3).
 */
export type CanonicalSale = {
  /** Dedupe key in price_sales: source-prefixed, never a bare house id. */
  itemId: string;
  source: SaleSource;
  /** AUCTION, FIXED_PRICE, FIXED, best_offer_accepted, ... as published. */
  saleType: string | null;
  /** Winning bid / accepted price before any premium, cents. Null when the house never published one (Heritage via 130point). */
  hammerPriceCents: number | null;
  /** Buyer's premium in cents, or null when unknown. Goldin's `raw.buyer_premium` is a PERCENT (22.0 = 22%), not dollars — never stored as cents directly. */
  buyerPremiumCents: number | null;
  /** What the buyer paid, premium included, cents. The comp price — null means the row cannot price anything and is dropped at ingest. */
  allInPriceCents: number | null;
  isGraded: boolean;
  grader: string | null;
  grade: string | null;
  /** Raw condition label (NM/LP/MP/HP/DMG) when the sale is ungraded and the house states one. */
  conditionRaw: string | null;
  /** Never invented: null when the house did not publish one. */
  certNumber: string | null;
  /** True when the house published no cert for this sale — the row still records, flagged. */
  certMissing: boolean;
  bidCount: number | null;
  /** ISO date/time the sale happened, or null when the house gave none. */
  soldAt: string | null;
  sourceUrl: string | null;
  listingTitleRaw: string;
  /** Why the row is left out of comps: junk, unpaid, estimate, ... Empty means usable. */
  flags: string[];
  /** Goldin tier / Fanatics auction type, normalized. Null on fixed-price sales. */
  tier: AuctionTier;
  /** Fanatics only: "ebay" when the lot sold in a house auction held on eBay (pre-Aug 2021 MONTHLY/FLASH) — the eBay side already holds that sale, so ingest keeps one side. */
  venue: string | null;
  /** Fanatics only: the house's payment status as recorded ("Paid", "Unpaid", ...). */
  paymentStatus: string | null;
  /** Fanatics only: false means the house showed the sale as not paid when recorded — never a comp. */
  paymentConfirmed: boolean | null;
  /** True when the published price is the house's estimate, not a posted final price (Fanatics Premier lots). Estimates never enter comps. */
  isEstimate: boolean;
  /**
   * Slice 18B (§34.3): true only when the cert check passed for this
   * sale — the grader's record showed this cert at this grade. Absent
   * or false means unverified, never auto-verified; the store defaults
   * it to false and migration 033 carries it as `verified`.
   */
  verified?: boolean;
  /**
   * Slice 18C (§34.7, migration 037): where this sale came from —
   * 'collector' for every API/collector row, 'chat-seeded' for rows
   * loaded from Dan's chat history. Absent reads as 'collector' at
   * the store; the column default covers rows written before 037.
   */
  provenance?: string | null;
};

function asCents(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value * 100);
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function asInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.max(0, Math.floor(value));
}

function asDate(value: unknown): string | null {
  const text = asString(value);
  if (!text) return null;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

/** Pure: cents from a dollar figure, or from a percent of a base — never both mixed up. */
function premiumCents(premium: unknown, pct: unknown, hammerCents: number | null, allInCents: number | null): number | null {
  // A dollar premium, when the house states one outright.
  const direct = asCents(premium);
  if (direct != null) return direct;
  // A percent of the hammer: Goldin/Fanatics publish 22.0 / 20.0.
  if (typeof pct === "number" && Number.isFinite(pct) && pct > 0 && pct < 100 && hammerCents != null) {
    return Math.round((hammerCents * pct) / 100);
  }
  // Last resort: the gap between all-in and hammer, when both are known.
  if (allInCents != null && hammerCents != null && allInCents >= hammerCents) return allInCents - hammerCents;
  return null;
}

/**
 * Pure: junk flags from a listing title, shared by all three house
 * adapters and the comp engine — lots, proxies, mystery packs,
 * damaged outliers, reprints. A flagged row is stored with its flags
 * (so a reader can eyeball it) but never enters a median. The words
 * are title words, not grades: "lot of 2" is junk, "Lot" in a card
 * name is not a word this matcher knows.
 */
export function junkFlagsForTitle(title: string): string[] {
  const text = ` ${title.toLowerCase()} `;
  const flags: string[] = [];
  if (/\blot of\b|\blot\b.*\bx\s?\d+\b|\b\d+\s*(x|pcs|pieces|cards)\b/.test(text) && !/single/.test(text)) flags.push("lot");
  if (/\bproxy\b|\bproxies\b|\breprint\b|\breplica\b|\bcustom card\b|\bfake\b|\bcounterfeit\b/.test(text)) flags.push("proxy");
  if (/\bmystery\b.*\b(pack|box|bag)\b|\bmystery pack\b/.test(text)) flags.push("mystery-pack");
  if (/\bdamaged\b|\bfor parts\b|\bheavily played\b|\bpoor condition\b|\bdmg\b/.test(text)) flags.push("damaged");
  if (/\bsealed\b.*\b(box|case|pack)\b/.test(text)) flags.push("sealed");
  return flags;
}

/** Pure: normalize a Goldin tier word to the canonical tier, or null when it is not a tier. */
export function normalizeGoldinTier(value: unknown): AuctionTier {
  const text = asString(value);
  if (!text) return null;
  const lower = text.toLowerCase();
  if (lower === "weekly") return "Weekly";
  if (lower === "elite") return "Elite";
  if (lower === "thematic") return "Thematic";
  if (lower === "fixed_price" || lower === "fixed price" || lower === "marketplace") return "Fixed_Price";
  if (lower === "monthly") return "Monthly";
  if (lower === "premier") return "Premier";
  return null;
}

/** Pure: normalize a Fanatics auction-type word (WEEKLY/PREMIER/MONTHLY) to the canonical tier. */
export function normalizeFanaticsTier(value: unknown): AuctionTier {
  const text = asString(value);
  if (!text) return null;
  const upper = text.toUpperCase();
  if (upper === "WEEKLY") return "Weekly";
  if (upper === "PREMIER") return "Premier";
  if (upper === "MONTHLY") return "Monthly";
  if (upper === "FLASH") return "Monthly";
  return normalizeGoldinTier(value);
}

function gradeFromAuthenticity(auth: Record<string, unknown>): { isGraded: boolean; grader: string | null; grade: string | null; certNumber: string | null } {
  const basis = asString(auth.basis);
  const grader = asString(auth.grader)?.toUpperCase() ?? null;
  const grade = asString(auth.grade);
  const certNumber = asString(auth.cert_number);
  const isGraded = basis === "graded" && grader != null && grade != null;
  return { isGraded, grader: isGraded ? grader : null, grade: isGraded ? grade : null, certNumber };
}

/**
 * Pure: one CompsAPI Goldin row (`GET /v1/sold?source=goldin`) onto
 * the canonical record, or null when the row cannot be stored — no
 * usable price, or no identity to dedupe on. `price` is the hammer
 * (excl. premium); `price_paid` is the all-in total. The premium in
 * `raw` is a percent — `buyer_premium: 22.0` on a $67,000 hammer is
 * 22%, $14,740, and `raw.price_incl_bp` ($81,740) proves it. A row
 * whose premium is unknown but whose all-in is known still records:
 * the all-in is the comp price, the premium stays null.
 * Cert: Goldin never publishes one — certNumber is always null and
 * certMissing true. That is the house's limit, stated, not a gap to
 * fill by guessing from the title.
 */
export function normalizeGoldinRow(row: unknown): CanonicalSale | null {
  const item = recordOf(row);
  const raw = recordOf(item.raw);
  const auth = recordOf(item.authenticity);
  const hammerCents = asCents(item.price ?? raw.hammer_price);
  const allInCents = asCents(item.price_paid ?? raw.price_incl_bp);
  const title = asString(item.title) ?? "";
  const auctionId = asString(raw.auction_id);
  const lotNumber = raw.lot_number != null ? String(raw.lot_number) : null;
  const itemId = asString(item.item_id);
  // Dedupe identity: the house's own item id when present, else
  // auction + lot — a lot can never be mistaken for an eBay item id.
  const dedupe = itemId ? `goldin:${itemId}` : auctionId && lotNumber ? `goldin:${auctionId}:${lotNumber}` : asString(item.url) ? `goldin:${item.url}` : null;
  if (dedupe == null || allInCents == null) return null;
  const grade = gradeFromAuthenticity(auth);
  const bidCount = asInt(item.bids ?? raw.bid_count ?? raw.number_of_bids);
  return {
    itemId: dedupe,
    source: "goldin",
    saleType: asString(item.format) ?? null,
    hammerPriceCents: hammerCents,
    buyerPremiumCents: premiumCents(null, raw.buyer_premium ?? raw.buyer_premium_pct, hammerCents, allInCents),
    allInPriceCents: allInCents,
    isGraded: grade.isGraded,
    grader: grade.grader,
    grade: grade.grade,
    conditionRaw: null,
    certNumber: null,
    certMissing: true,
    bidCount,
    soldAt: asDate(item.last_sold),
    sourceUrl: asString(item.url),
    listingTitleRaw: title,
    flags: junkFlagsForTitle(title),
    tier: normalizeGoldinTier(raw.auction_type),
    venue: null,
    paymentStatus: null,
    paymentConfirmed: null,
    isEstimate: false,
  };
}

/**
 * Pure: one CompsAPI Fanatics Collect row (`GET /v1/sold?source=fanatics`)
 * onto the canonical record, or null when it cannot be stored. `price`
 * is what the buyer paid (hammer + 20% premium); `raw.hammer_price`
 * and `raw.price_incl_bp` give both figures. Unpaid rows
 * (`payment_confirmed: false`) and estimated prices
 * (`price_is_estimate: true`) are flagged, never comps — ingest drops
 * them. A `venue: "ebay"` row sold in a house auction held on eBay:
 * the eBay side already holds that sale, so ingest keeps one side and
 * drops the Fanatics copy. Cert numbers are real here
 * (`authenticity.verified: true` when one is present).
 */
export function normalizeFanaticsRow(row: unknown): CanonicalSale | null {
  const item = recordOf(row);
  const raw = recordOf(item.raw);
  const auth = recordOf(item.authenticity);
  const allInCents = asCents(item.price ?? raw.price_incl_bp);
  const hammerCents = asCents(raw.hammer_price ?? raw.final_bid);
  const title = asString(item.title) ?? "";
  const itemId = asString(item.item_id);
  const lotNumber = asString(raw.lot_number);
  const dedupe = itemId ? `fanatics:${itemId}` : asString(item.url) ? `fanatics:${item.url}` : lotNumber ? `fanatics:${lotNumber}` : null;
  if (dedupe == null || allInCents == null) return null;
  const grade = gradeFromAuthenticity(auth);
  const paymentConfirmed = typeof item.payment_confirmed === "boolean" ? item.payment_confirmed : null;
  const paymentStatus = asString(raw.payment_status);
  const isEstimate = item.price_is_estimate === true;
  const venue = asString(item.venue);
  const flags = junkFlagsForTitle(title);
  if (paymentConfirmed === false) flags.push("unpaid");
  if (isEstimate) flags.push("estimate");
  if (venue === "ebay") flags.push("venue-ebay");
  return {
    itemId: dedupe,
    source: "fanatics",
    saleType: asString(item.format) ?? null,
    hammerPriceCents: hammerCents,
    buyerPremiumCents: premiumCents(null, raw.buyer_premium_pct, hammerCents, allInCents),
    allInPriceCents: allInCents,
    isGraded: grade.isGraded,
    grader: grade.grader,
    grade: grade.grade,
    conditionRaw: grade.isGraded ? null : asString(item.condition),
    certNumber: grade.certNumber,
    certMissing: grade.isGraded && grade.certNumber == null,
    bidCount: asInt(item.bids ?? raw.bid_count),
    soldAt: asDate(item.last_sold ?? raw.sold_date_local),
    sourceUrl: asString(item.url),
    listingTitleRaw: title,
    flags,
    tier: normalizeFanaticsTier(raw.auction_type),
    venue,
    paymentStatus,
    paymentConfirmed,
    isEstimate,
  };
}

function heritageGrade(grading: Record<string, unknown>, title: string): { isGraded: boolean; grader: string | null; grade: string | null } {
  const company = asString(grading.company)?.toUpperCase() ?? null;
  const grade = asString(grading.grade);
  if (company && grade) return { isGraded: true, grader: company, grade };
  // 130point reads the grade from the title; when its grading block is
  // absent, a "PSA 9" in the title is still a graded sale — but a bare
  // title guess is weaker, so only accept the strict "GRADER N[.5]" shape.
  const match = /\b(PSA|BGS|CGC|SGC|TAG)\s+(\d{1,2}(?:\.5)?)\b/i.exec(title);
  if (match) return { isGraded: true, grader: (match[1] ?? "").toUpperCase(), grade: match[2] ?? null };
  return { isGraded: false, grader: null, grade: null };
}

/**
 * Pure: one ReefAPI 130point row (`POST /130point/v1/search`,
 * `marketplace: "heritage"`) onto the canonical record, or null when
 * it cannot be stored. `sold_price` is what the buyer paid, premium
 * included — the hammer is NOT published, so hammerPriceCents and
 * buyerPremiumCents stay null rather than guessed from a 25% rate.
 * Rows in another currency are dropped unless the caller asked for
 * USD conversion (`price_converted`): comps are USD-only, and a
 * silent FX guess would corrupt the median. 130point publishes no
 * cert numbers, so Heritage rows are always uncerted. `sale_type`
 * distinguishes auctions from buy-now/fixed sales.
 */
export function normalizeHeritageRow(row: unknown): CanonicalSale | null {
  const item = recordOf(row);
  const marketplace = asString(item.marketplace)?.toLowerCase();
  if (marketplace !== "heritage") return null;
  const currency = asString(item.currency)?.toUpperCase();
  // price_converted is present when the caller passed currency=USD.
  const converted = asCents(item.price_converted);
  const priceCents = currency === "USD" ? asCents(item.sold_price) : converted;
  const title = asString(item.title) ?? "";
  const url = asString(item.url ?? item.link);
  if (priceCents == null || !url) return null;
  const grade = heritageGrade(recordOf(item.grading), title);
  const bids = asInt(item.bids ?? item.bid_count);
  return {
    itemId: `heritage:${url}`,
    source: "heritage",
    saleType: asString(item.sale_type) ?? null,
    hammerPriceCents: null,
    buyerPremiumCents: null,
    allInPriceCents: priceCents,
    isGraded: grade.isGraded,
    grader: grade.grader,
    grade: grade.grade,
    conditionRaw: null,
    certNumber: null,
    certMissing: true,
    bidCount: bids,
    soldAt: asDate(item.sold_at ?? item.sale_date),
    sourceUrl: url,
    listingTitleRaw: title,
    flags: junkFlagsForTitle(title),
    tier: null,
    venue: null,
    paymentStatus: null,
    paymentConfirmed: null,
    isEstimate: false,
  };
}

/** True when a CompsAPI key is set. The key value itself is never exposed. */
export function compsApiKeyConfigured(): boolean {
  return Boolean(process.env.COMPSAPI_KEY?.trim());
}

export type HouseSalesResult = { configured: boolean; sales: CanonicalSale[] };

type CompsApiFetch = (source: "goldin" | "fanatics", query: string, limit: number) => Promise<unknown>;
type ReefFetch = (action: string, payload: Record<string, unknown>) => Promise<unknown>;

/** The real CompsAPI fetcher: one GET with the key in X-API-Key, redirects refused. */
async function fetchCompsApiSold(source: "goldin" | "fanatics", query: string, limit: number): Promise<unknown> {
  const key = process.env.COMPSAPI_KEY?.trim();
  if (!key) return null;
  const url = new URL("https://api.compsapi.com/v1/sold");
  url.searchParams.set("source", source);
  url.searchParams.set("q", query);
  url.searchParams.set("limit", String(Math.max(1, Math.min(100, Math.floor(limit) || 10))));
  url.searchParams.set("stats", "1");
  try {
    const response = await fetch(url, {
      headers: { "x-api-key": key, "user-agent": "Charsi/1.0" },
      signal: AbortSignal.timeout(15000),
      redirect: "error",
    });
    if (!response.ok) return null;
    const data = (await response.json()) as unknown;
    await recordApiUsage("compsapi", 1);
    return data;
  } catch {
    return null;
  }
}

/** The real ReefAPI fetcher: one POST with the key in x-api-key, redirects refused. */
async function fetchReefApi(action: string, payload: Record<string, unknown>): Promise<unknown> {
  const key = process.env.REEFAPI_KEY?.trim();
  if (!key) return null;
  try {
    const response = await fetch(`https://api.reefapi.com/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "user-agent": "Charsi/1.0" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20000),
      redirect: "error",
    });
    if (!response.ok) return null;
    const data = (await response.json()) as unknown;
    await recordApiUsage("reefapi", 1);
    return data;
  } catch {
    return null;
  }
}

function rowsOf(payload: unknown): unknown[] {
  if (!payload || typeof payload !== "object") return [];
  const root = payload as Record<string, unknown>;
  // CompsAPI: { items: [...] } at the top level. ReefAPI: { ok, data: { items | results | sales } }.
  if (Array.isArray(root.items)) return root.items;
  const data = recordOf(root.data);
  if (Array.isArray(data.items)) return data.items;
  if (Array.isArray(data.results)) return data.results;
  if (Array.isArray(data.sales)) return data.sales;
  return [];
}

export type HouseSalesDeps = {
  /** Override for tests — defaults to the live client. */
  fetchCompsApi?: CompsApiFetch;
  /** Override for tests — defaults to the live client. */
  fetchReefApi?: ReefFetch;
};

/**
 * Goldin past sales for one card + grade: one CompsAPI search, newest
 * first. The query reuses the SoldComps keyword builder so the house
 * search names the same card the eBay search does. Never throws for a
 * missing key or a failed call — it answers with empty sales.
 */
export async function fetchGoldinSales(card: PublicCard, printSlug: string | null, grade: SoldGrade = null, limit = 10, deps: HouseSalesDeps = {}): Promise<HouseSalesResult> {
  if (!compsApiKeyConfigured() && !deps.fetchCompsApi) return { configured: false, sales: [] };
  const fetchApi = deps.fetchCompsApi ?? fetchCompsApiSold;
  const payload = await fetchApi("goldin", buildSoldQuery(card, printSlug, grade), limit);
  const sales = rowsOf(payload)
    .map((row) => normalizeGoldinRow(row))
    .filter((sale): sale is CanonicalSale => sale !== null);
  return { configured: true, sales };
}

/** Fanatics Collect past sales for one card + grade — same shape as Goldin, `source=fanatics`. Never throws. */
export async function fetchFanaticsSales(card: PublicCard, printSlug: string | null, grade: SoldGrade = null, limit = 10, deps: HouseSalesDeps = {}): Promise<HouseSalesResult> {
  if (!compsApiKeyConfigured() && !deps.fetchCompsApi) return { configured: false, sales: [] };
  const fetchApi = deps.fetchCompsApi ?? fetchCompsApiSold;
  const payload = await fetchApi("fanatics", buildSoldQuery(card, printSlug, grade), limit);
  const sales = rowsOf(payload)
    .map((row) => normalizeFanaticsRow(row))
    .filter((sale): sale is CanonicalSale => sale !== null);
  return { configured: true, sales };
}

/** True when a ReefAPI key is set. The key value itself is never exposed. */
export function reefApiKeyConfigured(): boolean {
  return Boolean(process.env.REEFAPI_KEY?.trim());
}

/**
 * Heritage Auctions past sales for one card + grade, via ReefAPI
 * 130point (`marketplace: "heritage"`). The query names the card the
 * same way the other house searches do, plus the grader/grade params
 * 130point reads as its own filters; `currency: "USD"` asks for a
 * converted price on non-USD rows. Never throws.
 */
export async function fetchHeritageSales(card: PublicCard, printSlug: string | null, grade: SoldGrade = null, limit = 10, deps: HouseSalesDeps = {}): Promise<HouseSalesResult> {
  if (!reefApiKeyConfigured() && !deps.fetchReefApi) return { configured: false, sales: [] };
  const fetchApi = deps.fetchReefApi ?? fetchReefApi;
  const query = buildSoldQuery(card, printSlug, grade);
  const payload: Record<string, unknown> = { query, marketplace: "heritage", currency: "USD", limit: Math.max(1, Math.min(200, Math.floor(limit) || 10)) };
  if (grade) {
    payload.grader = grade.company.trim().toUpperCase();
    payload.grade = grade.grade.trim();
  }
  const body = await fetchApi("130point/v1/search", payload);
  const sales = rowsOf(body)
    .map((row) => normalizeHeritageRow(row))
    .filter((sale): sale is CanonicalSale => sale !== null);
  return { configured: true, sales };
}
