import { editionClause } from "./listing-match";
import type { Edition } from "./format";
import type { ListingLane, PublicCard } from "./types";
import { EBAY_WEAR, WEAR_LABEL, type Wear } from "./wear";

// Nintendo Black Star Promos are "Nintendo Promos" on TCGplayer, and the
// number on the card is 039, not the catalog's 39. Searching the catalog
// set name plus the short number returns no products.
function nintendoPromo(card: PublicCard): boolean {
  return card.setId === "np";
}

function printedPromoNumber(card: PublicCard): string {
  return /^\d+$/.test(card.number) ? card.number.padStart(3, "0") : card.number;
}

// Catalog names carry the ★ glyph for gold-star cards ("Rayquaza ★"), and
// almost no seller puts a literal ★ in a title — they write "gold star".
// Search phrases use the words instead, everywhere the name is searched.
export function searchCardName(card: PublicCard): string {
  return card.name
    .replace(/★/g, "Gold Star")
    .replace(/☆/g, "Star")
    .replace(/\s+/g, " ")
    .trim();
}

// eBay keyword search matches whole tokens. NFKD splits "Pokémon" into
// "Poke" plus a combining accent — replacing the accent with a space
// ("Poke mon") matches nothing, so strip the marks instead. The same
// deburr the rest of the codebase uses (format.ts fileSlug, parse.ts).
export function asciiWords(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\u0000-\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// A set name as eBay search terms. The trailing "Set"/"Series" and the
// generic word "Card" are words no seller writes in a title — "Pokémon
// Card VS" is listed as "Pokemon VS" / "Japanese VS" — and every extra
// required term eBay cannot match empties the lane. "Pokémon Card VS"
// becomes "Pokemon VS"; "Pokémon Card 151" becomes "Pokemon 151".
export function searchSetTerm(name: string): string {
  const trimmed = name
    .replace(/\s+base\s+set$/i, "")
    .replace(/\s+(set|series)$/i, "")
    .replace(/\bcard\b/gi, " ")
    .trim();
  return asciiWords(trimmed);
}

// The ONE eBay keyword builder (Dec 22 Espeon fix): the "Open eBay" link
// (ebaySearchUrl) and the live lane query (ebay.ts searchQuery) build
// _nkw/q from the same tokens, so a click-through can never disagree
// with the lane. Rules: name + set term + the number in the format
// sellers actually write in titles for that card — `#<digits>` by
// default (POP Series 5 sellers write "#16", never "16/17", so the
// fraction token did not match the $35,000 PSA 8), the `n/total`
// fraction when the card's sellers write it that way (Espeon 4/113
// sellers write "4/113" — 160 eBay results, Dec 22 — via
// card.sellerNumberFormat). No blanket ban either way: match the
// sellers. Never parentheses. Grade travels as keywords in _nkw (the
// same words the lane query carries — "PSA 8") AND as aspect params,
// so the link and the lane can never disagree about the grade either.
export function ebayKeywordTerms(card: PublicCard): string {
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
  // number returns nothing from eBay, so search the printed number only.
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
  // No parentheses anywhere in the query: a (39/40, #39) group makes
  // eBay run a strict search with no partial-match fallback, and sellers
  // write #039 and never 39/40, so the lane came back empty. Plain terms
  // let eBay relax; the client matchers still enforce the exact number,
  // printing and grade.
  // The number term uses the format sellers actually write in titles
  // for this card. eBay matches search words against the words in
  // listing titles: POP Series 5 sellers write "#16", never "16/17",
  // so the fraction token did not match the $35,000 PSA 8 (it dropped
  // under "Results matching fewer words"). The default is therefore
  // `#<digits>`. But a fraction is fine when sellers write it — Espeon
  // 4/113 sellers write "4/113" — so a card can override the format
  // with sellerNumberFormat: "fraction", which builds `n/total` from
  // the catalog number and printed total. The override only applies
  // where the default `#<digits>` would: the Nintendo promo and
  // leading-zero branches above are untouched.
  const sellerFraction = card.sellerNumberFormat === "fraction" && /^\d+$/.test(digits) && Number.isFinite(card.printedTotal) && card.printedTotal > 0;
  const number = nintendoPromo ? digits.padStart(3, "0") : leadingZero ? "" : sellerFraction ? `${digits}/${card.printedTotal}` : /^\d+$/.test(digits) ? `#${digits}` : card.number;
  // A Japanese set name is not a term eBay sellers use — strip it the same
  // way as the name, so a Japanese card searches on its English alias plus
  // number instead of coming back empty. English set names are ASCII, so
  // this is a no-op for them.
  const set = nintendoPromo ? "" : searchSetTerm(card.setName);
  return ["Pokemon", name, set, number].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
}

export function searchPhrase(card: PublicCard): string {
  // Every outbound search link (Goldin, Fanatics Collect, ALT, Facebook
  // Marketplace, Google site search) shares the one eBay keyword
  // builder, so the number term can never drift from the lane again.
  return ebayKeywordTerms(card);
}

export type Grading = { company: string; grade: string };

// The grade words in a search query — shared by the lane query
// (ebay.ts searchQuery) and the click-through link (ebaySearchUrl),
// so the two can never disagree about the grade. Dec 22 follow-up:
// the Espeon page's link carried "#16" but not "PSA 8" while the lane
// query carried both, so link and lane disagreed. A graded view
// searches "PSA 8"; a raw view excludes graded keywords, the same
// exclusions the lane query uses.
export function gradeKeywordTerms(grading: Grading | null | undefined, raw: boolean): string {
  if (raw) return "-PSA -BGS -CGC -SGC -TAG -graded";
  return grading ? `${grading.company} ${grading.grade}` : "";
}

export function finishTerm(variantKey: string | null | undefined): string {
  if (!variantKey) return "";
  if (/reverse/i.test(variantKey)) return "reverse holo";
  if (/holo/i.test(variantKey)) return "holo";
  return "";
}

const EBAY_GRADER: Record<string, string> = {
  PSA: "Professional Sports Authenticator (PSA)",
  BGS: "Beckett Grading Services (BGS)",
  CGC: "Certified Guaranty Company (CGC)",
  SGC: "Sportscard Guaranty Corporation (SGC)",
  TAG: "Technical Authentication & Grading (TAG)",
};

export function ebaySearchUrl(card: PublicCard, lane: "auction" | "bin" | "sold", grading?: Grading | null, finish?: string, wear?: Wear | null, edition?: Edition | null, raw?: boolean): string {
  const url = new URL("https://www.ebay.com/sch/183454/i.html");
  // _nkw is the shared keyword builder — the same tokens the live lane
  // query uses, so the link and the lane can never disagree. The grade
  // words ride in _nkw (gradeKeywordTerms, the same words the lane
  // query carries) AND as the Graded/Grade aspect params below: the
  // aspects filter, the keywords keep the exact-match section honest.
  const parts = [ebayKeywordTerms(card), finish ?? "", editionClause(edition ?? null), wear === "DMG" ? "damaged" : "", gradeKeywordTerms(grading, raw ?? false)];
  url.searchParams.set("_nkw", parts.filter(Boolean).join(" "));
  url.searchParams.set("_sacat", "183454");
  if (lane === "auction") {
    url.searchParams.set("LH_Auction", "1");
    url.searchParams.set("_sop", "1");
  }
  if (lane === "bin") {
    url.searchParams.set("LH_BIN", "1");
    url.searchParams.set("_sop", "10");
  }
  if (lane === "sold") {
    url.searchParams.set("LH_Sold", "1");
    url.searchParams.set("LH_Complete", "1");
    url.searchParams.set("_sop", "13");
  }
  const grader = grading ? EBAY_GRADER[grading.company] : undefined;
  if (grading && grader) {
    url.searchParams.set("rt", "nc");
    url.searchParams.set("Graded", "Yes");
    url.searchParams.set("Grade", grading.grade);
  }
  // eBay emits the grader aspect double-encoded (Professional%2520Grader=…).
  // A normal query parameter is ignored, so the graded filter never turns on
  // and raw cards stay in the results. Append it after the other params.
  const cardCondition = !grader && wear ? EBAY_WEAR[wear] : undefined;
  if (cardCondition) url.searchParams.set("rt", "nc");
  const aspects = [grader ? ebayAspect("Professional Grader", grader) : "", cardCondition ? ebayAspect("Card Condition", cardCondition) : ""].filter(Boolean);
  const aspect = aspects.length ? `&${aspects.join("&")}` : "";
  return affiliateUrl(`${url.toString()}${aspect}`);
}

function ebayForm(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

function ebayAspect(name: string, value: string): string {
  return `${ebayForm(ebayForm(name))}=${ebayForm(ebayForm(value))}`;
}

export function tcgplayerSearchUrl(card: PublicCard): string {
  const url = new URL("https://www.tcgplayer.com/search/pokemon/product");
  const query = nintendoPromo(card) ? `${searchCardName(card)} ${printedPromoNumber(card)}` : `${searchCardName(card)} ${card.setName} ${card.number}`;
  url.searchParams.set("q", query.replace(/\s+/g, " ").trim());
  url.searchParams.set("view", "grid");
  return affiliateUrl(url.toString());
}

const TCG_PRINTING: Record<string, string> = {
  normal: "Normal",
  holofoil: "Holofoil",
  reverseHolofoil: "Reverse Holofoil",
  "1stEdition": "1st Edition",
  "1stEditionNormal": "1st Edition",
  "1stEditionHolofoil": "1st Edition Holofoil",
  unlimited: "Unlimited",
  unlimitedNormal: "Unlimited",
  unlimitedHolofoil: "Unlimited Holofoil",
  firstEditionShadowless: "1st Edition",
  firstEditionShadowlessHolofoil: "1st Edition Holofoil",
  unlimitedShadowless: "Unlimited",
  unlimitedShadowlessHolofoil: "Unlimited Holofoil",
};

// A product page with no printing or condition selected mixes every copy.
// Raw links open that printing in Near Mint, which is the condition the price is being compared with.
export function tcgplayerProductUrl(href: string, variantKey: string | null | undefined, wear: Wear = "NM"): string {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return href;
  }
  if (!url.hostname.replace(/^www\./, "").endsWith("tcgplayer.com") || !url.pathname.includes("/product/")) return href;
  const printing = variantKey ? TCG_PRINTING[variantKey] : undefined;
  if (printing) url.searchParams.set("Printing", printing);
  url.searchParams.set("page", "1");
  url.searchParams.set("Condition", WEAR_LABEL[wear]);
  return url.toString();
}

export function affiliateUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return value;
  }
  const host = url.hostname.replace(/^www\./, "");
  if (host.endsWith("ebay.com")) return ebayAffiliate(url);
  if (host === "tcgplayer.com") return tcgplayerAffiliate(url);
  return value;
}

function ebayAffiliate(url: URL): string {
  const campaign = process.env.NEXT_PUBLIC_EBAY_CAMPAIGN_ID?.trim() ?? "";
  if (!/^\d{4,16}$/.test(campaign) || url.searchParams.has("campid")) return url.toString();
  url.searchParams.set("mkevt", "1");
  url.searchParams.set("mkcid", "1");
  url.searchParams.set("mkrid", "711-53200-19255-0");
  url.searchParams.set("campid", campaign);
  url.searchParams.set("toolid", "10001");
  return url.toString();
}

function tcgplayerAffiliate(url: URL): string {
  const base = process.env.NEXT_PUBLIC_TCGPLAYER_PARTNER_LINK?.trim() ?? "";
  if (!base.startsWith("https://partner.tcgplayer.com/")) return url.toString();
  const wrapped = new URL(base);
  wrapped.searchParams.set("u", url.toString());
  return wrapped.toString();
}

export function cardmarketSearchUrl(card: PublicCard): string {
  const url = new URL("https://www.cardmarket.com/en/Pokemon/Products/Search");
  url.searchParams.set("searchString", `${searchCardName(card)} ${card.setName}`);
  return url.toString();
}

export function goldinSearchUrl(card: PublicCard): string {
  const url = new URL("https://goldin.co/search");
  url.searchParams.set("q", searchPhrase(card));
  return url.toString();
}

function siteSearchUrl(site: string, card: PublicCard): string {
  const url = new URL("https://www.google.com/search");
  url.searchParams.set("q", `site:${site} ${searchPhrase(card)}`);
  return url.toString();
}

export function fanaticsSearchUrl(card: PublicCard): string {
  return siteSearchUrl("fanaticscollect.com", card);
}

export function altSearchUrl(card: PublicCard): string {
  return siteSearchUrl("alt.xyz", card);
}

export function facebookSearchUrl(card: PublicCard): string {
  const url = new URL("https://www.facebook.com/marketplace/search/");
  url.searchParams.set("query", searchPhrase(card));
  return url.toString();
}

export function emptyLane(card: PublicCard, lane: "auction" | "bin"): ListingLane {
  return {
    status: "unconfigured",
    listings: [],
    searchUrl: ebaySearchUrl(card, lane),
    notice: null,
  };
}

export function httpsHref(value: string | null | undefined, fallback: string): string {
  if (!value) return fallback;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return fallback;
    return url.toString();
  } catch {
    return fallback;
  }
}

export function allowedImageUrl(value: string): boolean {
  // Self-hosted catalog scans live under /images/ on our own origin
  // (Karen's Umbreon, the Shining Mew). A relative path can only ever
  // point back at this app, so it is safe by construction — but it must
  // stay inside /images/ and never climb out of it.
  if (value.startsWith("/images/")) {
    if (value.includes("..") || value.includes("\\") || value.includes("?") || value.includes("#")) return false;
    return true;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  // www.serebii.net hosts the 1997 CoroCoro Mew's catalog scan (and a
  // handful of other promo scans) — without it that card's picture can
  // never load in the sheet.
  const images = new Set([
    "images.pokemontcg.io",
    "images.scrydex.com",
    "tcgplayer-cdn.tcgplayer.com",
    "assets.tcgdex.net",
    "card-images.fetchtcg.com",
    "www.serebii.net",
  ]);
  if (!images.has(url.hostname)) return false;
  if (url.pathname.includes("..") || url.pathname.includes("\\")) return false;
  return true;
}
