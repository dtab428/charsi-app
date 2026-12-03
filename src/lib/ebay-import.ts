import { asCertNumber } from "./cert";
import type { IndexedCatalog } from "./catalog";
import { appToken, ebayApi, listingAmount } from "./ebay";
import { printSlugFor, type ImportMatch } from "./reddit-import";
import { resolveText } from "./resolve";
import type { Wear } from "./wear";

/**
 * eBay import — paste one of your eBay listing URLs, read it through
 * eBay's official Browse API (getItemByLegacyId), preview what it would
 * become, and save it as a draft. Same shape as the Reddit import.
 *
 * No scraping: eBay's User Agreement bans automated extraction, and the
 * site's bot walls would refuse a server-side page fetch anyway. The
 * Browse API is the granted route, on the same app token the market feed
 * already uses. No per-user eBay OAuth in v1 — read-only import is
 * app-token only; sync-back (marking the eBay listing sold when it sells
 * on Charsi) is a later slice.
 */

export type EbayItem = {
  legacyItemId: string;
  title: string;
  seller: string;
  price: { value: string; currency: string } | null;
  currentBidPrice: { value: string; currency: string } | null;
  bidCount: number | null;
  imageUrl: string | null;
  additionalImageUrls: string[];
  condition: string | null;
  /**
   * The listing description as eBay returns it (HTML). Only present
   * when the fetch asked for it with fieldgroups=PRODUCT — the
   * description is what ownership verification reads, and the default
   * getItemByLegacyId response does not carry it.
   */
  description: string | null;
  /** Item specifics, keyed by lowercased aspect name. */
  aspects: Record<string, string>;
  buyingOptions: string[];
  itemWebUrl: string;
  itemEndDate: string | null;
  itemCreationDate: string | null;
};

export type EbayImportParse = {
  matches: ImportMatch[];
  priceCents: number | null;
  currency: string;
  note: string;
  isAuction: boolean;
  bidCount: number | null;
  endsAt: string | null;
  seller: string;
  photos: string[];
  wear: Wear | null;
  certNumber: string | null;
};

const LOT = /\b(binder|collection|hundreds|lot\b|bulk|sealed|various|tons|many cards|whole set)\b/i;
const EBAY_HOST = /^(?:www\.)?(?:sandbox\.)?ebay\.[a-z]{2,}(?:\.[a-z]{2,})?$/i;
const ITEM_PATH = /^\/itm\/(?:[^/?#]+\/)?(\d+)(?:[/?#]|$)/;
const EBAY_FILLER = /\b(buy it now|free shipping|free returns?|top rated plus|or best offer|best offer|new listing|almost gone|only \d+ left|\d+ sold|\d+ watchers?|brand new|pre-owned|free delivery)\b/gi;

/** Pull the numeric legacy item id out of an eBay listing URL. Null when it isn't one. */
export function parseEbayItemUrl(url: string): string | null {
  const trimmed = url.trim();
  let parsed: URL;
  try {
    parsed = new URL(/^[a-z]+:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || !EBAY_HOST.test(parsed.hostname)) return null;
  return ITEM_PATH.exec(parsed.pathname)?.[1] ?? null;
}

/**
 * Strip an eBay title down to what the card resolver reads: dollar
 * amounts, "4/62" style number/total pairs, marketplace filler ("Buy It
 * Now", "Free shipping", "Top Rated Plus"), and the words Pokemon/Card/
 * Single that nearly every eBay title carries. Those extra words drag the
 * resolver below its confidence threshold, so they go before matching.
 * eBay titles are keyword-stuffed; the human-confirm step is what saves
 * the match.
 */
export function cleanEbayTitle(title: string): string {
  return title
    .replace(/\$[\d,]+(?:\.\d{1,2})?/g, " ")
    .replace(/\b(\d+)\s*\/\s*\d+\b/g, "$1")
    .replace(EBAY_FILLER, " ")
    .replace(/\b(pok[eé]mon|tcg|trading card game|single|card)\b/gi, " ")
    .replace(/[-–—]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** eBay's "Card Condition" aspect values, longest needle first so "Very Good" wins over "Good". */
const CONDITION_NEEDLES: [string, Wear][] = [
  ["near mint or better", "NM"],
  ["near mint", "NM"],
  ["mint", "NM"],
  ["lightly played", "LP"],
  ["excellent", "LP"],
  ["moderately played", "MP"],
  ["very good", "MP"],
  ["heavily played", "HP"],
  ["poor", "HP"],
  ["good", "HP"],
];

export function wearFromEbayCondition(value: string | null | undefined): Wear | null {
  if (!value) return null;
  const text = value.trim().toLowerCase();
  if (!text) return null;
  for (const [needle, wear] of CONDITION_NEEDLES) {
    if (text.includes(needle)) return wear;
  }
  return null;
}

/** The grader name from the listing's item specifics, normalized to the Charsi company vocabulary. */
export function companyFromEbay(value: string | null | undefined): string | null {
  if (!value) return null;
  const clean = value.trim().toLowerCase();
  if (clean === "psa") return "PSA";
  if (clean === "bgs" || clean === "beckett" || clean === "beckett grading services") return "BGS";
  if (clean === "cgc") return "CGC";
  if (clean === "tag") return "TAG";
  if (clean === "sgc") return "SGC";
  return null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function moneyField(value: unknown): { value: string; currency: string } | null {
  if (!value || typeof value !== "object") return null;
  const field = value as { value?: unknown; currency?: unknown };
  return typeof field.value === "string" && typeof field.currency === "string" ? { value: field.value, currency: field.currency } : null;
}

function ebayImageUrl(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const url = (value as { imageUrl?: unknown }).imageUrl;
  return typeof url === "string" && /^https:\/\/i\.ebayimg\.com\//.test(url) ? url : null;
}

function aspectMap(value: unknown): Record<string, string> {
  const aspects: Record<string, string> = {};
  if (!Array.isArray(value)) return aspects;
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const aspect = entry as { name?: unknown; value?: unknown };
    if (typeof aspect.name !== "string" || typeof aspect.value !== "string") continue;
    aspects[aspect.name.trim().toLowerCase()] = aspect.value.trim();
  }
  return aspects;
}

function normalizeEbayItem(legacyItemId: string, payload: Record<string, unknown>): EbayItem {
  const images = [ebayImageUrl(payload.image)];
  if (Array.isArray(payload.additionalImages)) {
    for (const entry of payload.additionalImages) images.push(ebayImageUrl(entry));
  }
  const seller = payload.seller && typeof payload.seller === "object" ? text((payload.seller as { username?: unknown }).username) : null;
  return {
    legacyItemId,
    title: (payload.title as string).slice(0, 300),
    seller: seller ?? "",
    price: moneyField(payload.price),
    currentBidPrice: moneyField(payload.currentBidPrice),
    bidCount: typeof payload.bidCount === "number" ? payload.bidCount : null,
    imageUrl: images[0] ?? null,
    additionalImageUrls: images.slice(1).filter((url): url is string => url !== null),
    condition: text(payload.condition),
    description: text(payload.description),
    aspects: aspectMap(payload.localizedAspects),
    buyingOptions: Array.isArray(payload.buyingOptions) ? (payload.buyingOptions.filter((entry) => typeof entry === "string") as string[]) : [],
    itemWebUrl: text(payload.itemWebUrl) ?? `https://www.ebay.com/itm/${legacyItemId}`,
    itemEndDate: text(payload.itemEndDate),
    itemCreationDate: text(payload.itemCreationDate),
  };
}

/**
 * Fetch one live eBay listing by its numeric id, through the Browse API.
 * Throws when the key is missing, the listing ended (Browse 404s on
 * ended listings — eBay only returns live ones), or eBay doesn't answer.
 *
 * Pass `withDescription` when the caller needs the listing description
 * (ownership verification): it adds `fieldgroups=PRODUCT`, which is the
 * field group that carries `description` in the getItemByLegacyId
 * response. Without it the response has no description field.
 */
export async function fetchEbayItem(
  legacyItemId: string,
  fetcher: typeof fetch = fetch,
  options: { withDescription?: boolean } = {},
): Promise<EbayItem> {
  const access = await appToken();
  if (!access) throw new Error("eBay didn’t accept the application key.");
  const url = new URL(`${ebayApi()}/buy/browse/v1/item/get_item_by_legacy_id`);
  url.searchParams.set("legacy_item_id", legacyItemId);
  if (options.withDescription) url.searchParams.set("fieldgroups", "PRODUCT");
  let response: Response | null = null;
  try {
    response = await fetcher(url.toString(), {
      signal: AbortSignal.timeout(12_000),
      headers: { authorization: `Bearer ${access}`, "X-EBAY-C-MARKETPLACE-ID": "EBAY_US" },
    });
  } catch {
    response = null;
  }
  if (!response) throw new Error("eBay didn’t answer in time.");
  if (response.status === 404) throw new Error("That eBay listing ended or was removed — eBay only returns live listings.");
  if (!response.ok) throw new Error(`eBay didn’t return that listing (HTTP ${response.status}).`);
  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!payload || typeof payload.title !== "string" || !payload.title) throw new Error("eBay didn’t return that listing.");
  return normalizeEbayItem(legacyItemId, payload);
}

function certFromSpecifics(raw: string | null, company: string | null): string | null {
  if (!raw) return null;
  const clean = raw.trim().toUpperCase().replace(/[\s-]/g, "");
  if (!clean) return null;
  // The seller's own listing specifics are the source, not OCR, so keep
  // the value even when it doesn't fit the company's usual shape — the
  // seller confirms or edits it on the draft.
  if (company) return asCertNumber(clean, company) ?? clean;
  return clean;
}

/**
 * Read an eBay listing the way the import form does — cards from the
 * title, price from the listing, pictures from eBay's CDN — and enrich
 * each match with the print, kind, and grade the listing states, so a
 * draft listing can be built from it. Never creates anything.
 *
 * Item specifics override the title when present: the listing's own
 * Grading Company / Grade / Certification Number / Card Condition are
 * structured fields, and eBay titles are keyword-stuffed. The price is
 * only read when the listing is in USD — Charsi lists in USD only.
 */
export function parseEbayItem(catalog: IndexedCatalog, item: EbayItem): EbayImportParse {
  const photos = [item.imageUrl, ...item.additionalImageUrls].filter((url): url is string => url !== null).slice(0, 6);
  const base = {
    currency: listingAmount(item).currency,
    isAuction: item.price == null && item.currentBidPrice != null,
    bidCount: item.bidCount,
    endsAt: item.itemEndDate,
    seller: item.seller,
    photos,
  };
  const aspects = item.aspects;
  const company = companyFromEbay(aspects["grading company"] ?? aspects["grader"] ?? aspects["professional grader"]);
  const gradeMatch = (aspects["grade"] ?? "").match(/(\d+(?:\.\d+)?)/);
  const grade = gradeMatch?.[1] ?? null;
  const certNumber = certFromSpecifics(aspects["certification number"] ?? aspects["cert number"] ?? aspects["certification no"] ?? null, company);
  const wear = wearFromEbayCondition(aspects["card condition"] ?? aspects["condition"] ?? item.condition);
  const gradedAspect = (aspects["graded"] ?? "").trim().toLowerCase();

  if (LOT.test(item.title)) {
    return {
      ...base,
      matches: [],
      priceCents: null,
      note: "This listing is a group of cards. The title doesn’t name one printing, so nothing was pinned. A photo with several cards was not split apart.",
      wear,
      certNumber,
    };
  }
  const cleaned = cleanEbayTitle(item.title);
  let items: ReturnType<typeof resolveText> = [];
  try {
    items = resolveText(catalog, cleaned);
  } catch {
    items = [];
  }
  const matches: ImportMatch[] = [];
  const notes: string[] = [];
  let specificsOverrode = false;
  for (const resolved of items) {
    if (!resolved.card || (resolved.status !== "matched" && resolved.confidence < 0.72)) continue;
    const titleGrading = resolved.grading;
    const titleGraded = titleGrading?.grade != null;
    let kind: "raw" | "graded" = titleGraded ? "graded" : "raw";
    let matchCompany: string | null = titleGraded ? (titleGrading?.company ?? null) : null;
    let matchGrade: string | null = titleGraded ? (titleGrading?.grade ?? null) : null;
    if (gradedAspect === "no" || gradedAspect === "false") {
      kind = "raw";
      matchCompany = null;
      matchGrade = null;
    } else if (company != null || grade != null) {
      kind = "graded";
      if (company != null && matchCompany !== company) specificsOverrode = true;
      if (grade != null && matchGrade !== grade) specificsOverrode = true;
      matchCompany = company ?? matchCompany;
      matchGrade = grade ?? matchGrade;
    }
    if (titleGrading != null && titleGrading.grade == null) notes.push("The title names a grader but no grade, so this reads as raw — fix it when you review the draft.");
    matches.push({
      cardId: resolved.card.id,
      name: resolved.card.name,
      setName: resolved.card.setName,
      number: resolved.card.number,
      printedTotal: resolved.card.printedTotal,
      printSlug: printSlugFor(resolved),
      kind,
      company: matchCompany,
      grade: matchGrade,
    });
    if (matches.length >= 4) break;
  }
  const amount = listingAmount(item);
  const priceCents =
    amount.amount != null && amount.currency === "USD" && amount.amount >= 0.5 && amount.amount <= 100_000 ? Math.round(amount.amount * 100) : null;
  if (amount.currency !== "USD") notes.push(`This listing is priced in ${amount.currency} — Charsi lists in US dollars only, so no price was read.`);
  if (specificsOverrode) notes.push("The grade and company were read from the listing details, not the title.");
  if (matches.length === 0) {
    return { ...base, matches, priceCents, note: "The title doesn’t name one card clearly. Open the listing and use the pictures there.", wear, certNumber };
  }
  if (matches.length > 1) notes.push("The title names more than one card. These are the ones that read cleanly. A photo of several cards was not split apart.");
  if (base.isAuction) notes.push("This is an auction — set your Charsi asking price. The current bid was read as the starting price.");
  if (priceCents == null && amount.currency === "USD") notes.push("No price on the listing — enter one to draft it.");
  return { ...base, matches, priceCents, note: notes.join(" "), wear, certNumber };
}
