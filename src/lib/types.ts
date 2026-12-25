import type { Wear } from "./wear";

export type CatalogCard = {
  id: string;
  name: string;
  super: string;
  subs: string[];
  hp: string;
  types: string[];
  set: string;
  num: string;
  rarity: string;
  artist: string;
  dex: number | null;
  reg: string;
  small: string;
  large: string;
  attacks: string[];
  standard: string;
  expanded: string;
  /** "en" for the PokemonTCG dataset, "ja" for the TCGdex Japanese dataset. Absent means "en". */
  lang?: "en" | "ja";
  /** English display name for a Japanese card (curated alias or species-derived). Absent means the name is already English. */
  alias?: string;
  /** Extra Latin search tokens for a Japanese card (romaji, species name, nicknames). Japanese cards only. */
  search?: string[];
  /** Per-card release date (YYYY-MM-DD) when it differs from the set's — e.g. a hand-curated promo whose set spans years. Absent means the set's date. */
  released?: string;
};

export type CatalogSet = {
  id: string;
  name: string;
  series: string;
  code: string;
  printed: number;
  total: number;
  released: string;
  symbol: string;
  /** "en" for the PokemonTCG dataset, "ja" for the TCGdex Japanese dataset. Absent means "en". */
  lang?: "en" | "ja";
  /** English set name for a Japanese set (curated). Absent means the name is already English. */
  alias?: string;
};

export type PublicCard = {
  id: string;
  name: string;
  supertype: string;
  subtypes: string[];
  hp: string;
  types: string[];
  setId: string;
  setName: string;
  setCode: string;
  series: string;
  number: string;
  printedTotal: number;
  rarity: string;
  artist: string;
  dex: number | null;
  regulation: string;
  small: string;
  large: string;
  attacks: string[];
  standard: string;
  expanded: string;
  releaseDate: string;
  symbol: string;
  /** "en" for the PokemonTCG dataset, "ja" for the TCGdex Japanese dataset. */
  language: "en" | "ja";
  /** Name in the card's own language, when the display name is an English alias. */
  nativeName?: string;
  /** Set name in the set's own language, when the display set name is an English alias. */
  nativeSetName?: string;
  /**
   * How sellers write this card's number in eBay titles, when it is not
   * the default `#<digits>`. "fraction" means the `n/total` form — e.g.
   * Espeon 4/113, whose sellers write "4/113" (160 eBay results, Dec 22).
   * Absent means the default. See ebayKeywordTerms in links.ts.
   */
  sellerNumberFormat?: "fraction";
};

export type ResolveStatus = "matched" | "ambiguous" | "unmatched";

export type ResolveItem = {
  raw: string;
  quantity: number;
  modifiers: string[];
  grading: { company: string; grade: string | null } | null;
  finish: "normal" | "holo" | "reverse" | null;
  stampRead: boolean;
  /** Raw-card wear the query asked for ("near mint", "lightly played" …). Null when none. */
  condition: Wear | null;
  /** The query said "raw" (or "ungraded") — an ungraded card, not a slab. */
  rawCondition: boolean;
  status: ResolveStatus;
  confidence: number;
  notes: string[];
  corrections: string[];
  card: PublicCard | null;
  alternatives: PublicCard[];
};

export type VariantQuote = {
  key: string;
  label: string;
  market: number | null;
  low: number | null;
  mid: number | null;
  high: number | null;
  currency: string;
  productUrl?: string | null;
  image?: string | null;
  cardId?: string;
  /** Live TCGplayer listings for this printing, when the fallback found
      them (the product's total when one printing, that printing's count
      otherwise). Null/undefined when unknown — never guessed. */
  listings?: number | null;
  /** Condition of the cheapest live TCGplayer listing, e.g. "Near Mint".
      The lowest listing is often not Near Mint, so the label travels with
      the price instead of implying a condition. */
  lowCondition?: string | null;
};

export type TrendPoint = {
  days: number;
  change: number | null;
  percent: number | null;
};

export type GradedQuote = {
  company: string;
  grade: string;
  market: number | null;
  low: number | null;
  high: number | null;
  currency: string;
};

export type EuroSales = {
  trend: number | null;
  avg1: number | null;
  avg7: number | null;
  avg30: number | null;
  low: number | null;
};

export type CardmarketQuote = EuroSales & {
  currency: "EUR";
  updatedAt: string | null;
  url: string | null;
  holo: EuroSales | null;
};

export type PriceQuote = {
  source: "scrydex" | "pokemon-tcg" | "tcgdex" | "tcgplayer";
  updatedAt: string | null;
  productUrl: string | null;
  variants: VariantQuote[];
  cardmarket: CardmarketQuote | null;
  graded: GradedQuote[];
  trends: TrendPoint[];
};

export type Listing = {
  title: string;
  url: string;
  image: string | null;
  price: number | null;
  currency: string;
  bids: number | null;
  endsAt: string | null;
  listedAt: string | null;
  shipping: string | null;
  condition: string | null;
  /** eBay Browse itemId (e.g. "v1|...|0"), null when the source has none. The alerts cron uses it to dedupe emailed eBay items. */
  itemId: string | null;
};

export type ListingLane = {
  status: "live" | "unconfigured" | "error" | "empty";
  listings: Listing[];
  searchUrl: string;
  notice: string | null;
};

export type Pin = {
  source: "facebook" | "discord" | "other";
  price: string;
  note: string;
};

export type GameOption = {
  id: string;
  name: string;
  state: "live" | "next";
};
