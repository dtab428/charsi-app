import { asPrintSlug } from "./marketplace";

/**
 * Pure parsing, validation and URL building for the /listings browse
 * filters and pagination. No I/O, no database, no React — safe to unit
 * test and to import from server components, route handlers and client
 * components alike.
 *
 * URL params (all optional; anything invalid falls back to the default
 * instead of erroring, so a hand-edited URL never 500s):
 *
 *   card     card id the card page links with (?card=fossil-4)
 *   cardId   same as card (the API's name for it)
 *   print    print/edition slug, e.g. 1st-edition-holo
 *   printSlug same as print (the API's name for it)
 *   year     year printed, from the catalog card's releaseDate
 *   set      set id, e.g. base1 — matched against the catalog's set ids
 *   kind     raw | graded
 *   company  PSA | BGS | CGC | TAG | SGC (the companies collection entries carry)
 *   grade    10 | 9.5 | 9 | … | 1
 *   min      minimum price in dollars
 *   max      maximum price in dollars
 *   type     fixed | auction — fixed-price only, or auctions only
 *   sort     newest | ending — newest first (default), or ending soonest
 *   page     1-based page number, default 1
 *   pageSize 10 | 20 | 50, default 20
 *   sold     1 — show Charsi's completed sales instead of active
 *            listings. The other filters still apply (set, year, card,
 *            print, kind, grader, grade, price); type, sort and guild
 *            are about active listings and are ignored in sold mode.
 */

export const PAGE_SIZES = [10, 20, 50] as const;
export type PageSize = (typeof PAGE_SIZES)[number];
export const DEFAULT_PAGE_SIZE: PageSize = 20;
export const DEFAULT_PAGE = 1;

export type ListingKind = "raw" | "graded";
export type GradingCompany = "PSA" | "BGS" | "CGC" | "TAG" | "SGC";

/** Mirrors COMPANIES in ./feed — the companies a collection entry can carry. */
export const GRADING_COMPANIES: GradingCompany[] = ["PSA", "BGS", "CGC", "TAG", "SGC"];

/** Every grade any company issues: whole numbers 1–10, halves where offered. */
export const GRADE_OPTIONS = ["10", "9.5", "9", "8.5", "8", "7.5", "7", "6.5", "6", "5.5", "5", "4", "3", "2", "1"];

/**
 * Print slugs the price feed reports (see VARIANT_LABELS in ./format and
 * printingSlug in ./printing). The filter only ever sends one of these;
 * anything else is dropped by parseListingParams.
 */
export const PRINT_SLUG_OPTIONS = [
  "normal",
  "holo",
  "reverse-holo",
  "1st-edition",
  "1st-edition-holo",
  "1st-edition-normal",
  "unlimited",
  "unlimited-holo",
  "unlimited-normal",
  "unlimited-shadowless",
  "unlimited-shadowless-holo",
  "first-edition-holo",
  "first-edition-normal",
  "first-edition-shadowless",
  "first-edition-shadowless-holo",
] as const;

export type ListingTypeFilter = "fixed" | "auction";
export type ListingSort = "newest" | "endingSoonest";

export type ListingFilters = {
  cardId?: string;
  printSlug?: string;
  year?: number;
  setId?: string;
  kind?: ListingKind;
  company?: GradingCompany;
  grade?: string;
  minPriceCents?: number;
  maxPriceCents?: number;
  /** fixed-price only, auctions only, or (unset) both. */
  listingType?: ListingTypeFilter;
  /** newest first (default), or auctions ending soonest first. */
  sort?: ListingSort;
  /** Discord server id — only listings pulled from that server (slice 7). */
  guildId?: string;
  /**
   * Sold-only view: when true the /listings page shows Charsi's
   * completed sales (price_sales source 'charsi_internal') instead
   * of active listings. Public, no auth gate. The other filters
   * still narrow it; type, sort and guild are ignored in sold mode.
   */
  sold?: boolean;
};

export type ParsedListingParams = {
  filters: ListingFilters;
  page: number;
  pageSize: PageSize;
};

export type SearchParamsInput = Record<string, string | string[] | undefined>;

const MIN_YEAR = 1999; // First catalog set (Base) was released in 1999.
const MAX_PRICE_CENTS = 10_000_000; // $100,000, same ceiling as a listing price.

function firstValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function asInteger(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d+$/.test(value.trim())) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function parsePage(value: string | undefined): number {
  const parsed = asInteger(value);
  return parsed !== undefined && parsed >= 1 ? parsed : DEFAULT_PAGE;
}

function parsePageSize(value: string | undefined): PageSize {
  const parsed = asInteger(value);
  if (parsed !== undefined && (PAGE_SIZES as readonly number[]).includes(parsed)) return parsed as PageSize;
  return DEFAULT_PAGE_SIZE;
}

function parseYear(value: string | undefined): number | undefined {
  const parsed = asInteger(value);
  if (parsed === undefined || value?.trim().length !== 4) return undefined;
  const maxYear = new Date().getFullYear() + 1;
  return parsed >= MIN_YEAR && parsed <= maxYear ? parsed : undefined;
}

function parseSetId(value: string | undefined): string | undefined {
  const trimmed = value?.trim().toLowerCase();
  return trimmed && /^[a-z0-9-]{1,20}$/.test(trimmed) ? trimmed : undefined;
}

function parseCardId(value: string | undefined): string | undefined {
  const trimmed = value?.trim().toLowerCase();
  return trimmed && /^[a-z0-9-]{1,80}$/.test(trimmed) ? trimmed : undefined;
}

function parseKind(value: string | undefined): ListingKind | undefined {
  const trimmed = value?.trim().toLowerCase();
  return trimmed === "raw" || trimmed === "graded" ? trimmed : undefined;
}

function parseCompany(value: string | undefined): GradingCompany | undefined {
  const trimmed = value?.trim().toUpperCase();
  return (GRADING_COMPANIES as string[]).includes(trimmed ?? "") ? (trimmed as GradingCompany) : undefined;
}

function parseGrade(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || !/^(10|[1-9](\.5)?)$/.test(trimmed)) return undefined;
  return trimmed;
}

function parseListingType(value: string | undefined): ListingTypeFilter | undefined {
  const trimmed = value?.trim().toLowerCase();
  return trimmed === "fixed" || trimmed === "auction" ? trimmed : undefined;
}

function parseSort(value: string | undefined): ListingSort | undefined {
  const trimmed = value?.trim();
  // The URL spells it "ending" — short, shareable, and unambiguous.
  return trimmed === "ending" ? "endingSoonest" : trimmed === "newest" ? "newest" : undefined;
}

/** `sold=1` is the sold-only view; anything else (0, banana, empty) is dropped, never an error. */
function parseSold(value: string | undefined): boolean | undefined {
  return value?.trim() === "1" ? true : undefined;
}

/** A Discord server id is a 17–20 digit snowflake; anything else is not a server. */
export function parseGuildId(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && /^\d{17,20}$/.test(trimmed) ? trimmed : undefined;
}

/** Dollars ("12.50") → integer cents. $0 means "no bound" and is dropped. */
function parseDollarsToCents(value: string | undefined): number | undefined {
  const text = value?.trim();
  if (!text || !/^\d+(\.\d{1,2})?$/.test(text)) return undefined;
  const [whole, cents = ""] = text.split(".");
  const total = Number(whole) * 100 + Number((cents + "00").slice(0, 2));
  if (!Number.isSafeInteger(total) || total <= 0 || total > MAX_PRICE_CENTS) return undefined;
  return total;
}

/** Parse + validate one request's worth of /listings query params. */
export function parseListingParams(input: SearchParamsInput): ParsedListingParams {
  const filters: ListingFilters = {};
  const cardId = parseCardId(firstValue(input.card ?? input.cardId));
  if (cardId) filters.cardId = cardId;
  const printSlug = asPrintSlug(firstValue(input.print ?? input.printSlug));
  if (printSlug) filters.printSlug = printSlug;
  const year = parseYear(firstValue(input.year));
  if (year !== undefined) filters.year = year;
  const setId = parseSetId(firstValue(input.set));
  if (setId) filters.setId = setId;
  const kind = parseKind(firstValue(input.kind));
  if (kind) filters.kind = kind;
  const company = parseCompany(firstValue(input.company));
  if (company) filters.company = company;
  const grade = parseGrade(firstValue(input.grade));
  if (grade) filters.grade = grade;
  let minPriceCents = parseDollarsToCents(firstValue(input.min));
  let maxPriceCents = parseDollarsToCents(firstValue(input.max));
  // A backwards range is a typo, not an error: swap it.
  if (minPriceCents !== undefined && maxPriceCents !== undefined && minPriceCents > maxPriceCents) {
    [minPriceCents, maxPriceCents] = [maxPriceCents, minPriceCents];
  }
  if (minPriceCents !== undefined) filters.minPriceCents = minPriceCents;
  if (maxPriceCents !== undefined) filters.maxPriceCents = maxPriceCents;
  const listingType = parseListingType(firstValue(input.type));
  if (listingType) filters.listingType = listingType;
  const sort = parseSort(firstValue(input.sort));
  if (sort) filters.sort = sort;
  const guildId = parseGuildId(firstValue(input.guild));
  if (guildId) filters.guildId = guildId;
  const sold = parseSold(firstValue(input.sold));
  if (sold) filters.sold = sold;
  return {
    filters,
    page: parsePage(firstValue(input.page)),
    pageSize: parsePageSize(firstValue(input.pageSize)),
  };
}

/** Page math shared by the store and the API: totalPages is always ≥ 1. */
export function pageMath(total: number, page: number, pageSize: number): { total: number; page: number; pageSize: number; totalPages: number; offset: number } {
  const safeTotal = Math.max(0, Math.floor(total));
  const safeSize = Math.max(1, Math.floor(pageSize));
  const totalPages = Math.max(1, Math.ceil(safeTotal / safeSize));
  const clampedPage = Math.min(Math.max(1, Math.floor(page)), totalPages);
  return { total: safeTotal, page: clampedPage, pageSize: safeSize, totalPages, offset: (clampedPage - 1) * safeSize };
}

export function hasActiveFilters(filters: ListingFilters): boolean {
  return Object.values(filters).some((value) => value !== undefined);
}

/** The filter half of a /listings URL, without page/pageSize. */
export function filterParams(filters: ListingFilters): Record<string, string> {
  const params: Record<string, string> = {};
  if (filters.cardId) params.card = filters.cardId;
  if (filters.printSlug) params.print = filters.printSlug;
  if (filters.year !== undefined) params.year = String(filters.year);
  if (filters.setId) params.set = filters.setId;
  if (filters.kind) params.kind = filters.kind;
  if (filters.company) params.company = filters.company;
  if (filters.grade) params.grade = filters.grade;
  if (filters.minPriceCents !== undefined) params.min = (filters.minPriceCents / 100).toFixed(2).replace(/\.00$/, "");
  if (filters.maxPriceCents !== undefined) params.max = (filters.maxPriceCents / 100).toFixed(2).replace(/\.00$/, "");
  if (filters.listingType) params.type = filters.listingType;
  if (filters.sort) params.sort = filters.sort === "endingSoonest" ? "ending" : "newest";
  if (filters.guildId) params.guild = filters.guildId;
  if (filters.sold) params.sold = "1";
  return params;
}

/** Full /listings URL for a filtered, paginated view. Page 1 and the default page size are omitted so shared links stay short. */
export function listingsHref(filters: ListingFilters, page: number, pageSize: number): string {
  const params = new URLSearchParams(filterParams(filters));
  if (page > 1) params.set("page", String(page));
  if (pageSize !== DEFAULT_PAGE_SIZE) params.set("pageSize", String(pageSize));
  const query = params.toString();
  return query ? `/listings?${query}` : "/listings";
}
