import fs from "node:fs";
import path from "node:path";
import { getCatalog } from "./catalog";
import { normalize } from "./parse";
import {
  SEALED_GRADE_SCOPE,
  SEALED_PRINT_SLUG,
  isSealedProductId,
  sealedPrintKey,
  sealedTypeLabel,
  sealedTypePhrase,
  type SealedProductType,
} from "./sealed-ids";
import type { PublicCard } from "./types";

// The pure id/scope/label helpers live in sealed-ids (client-safe,
// no fs) and are re-exported here so server callers keep one import.
export { SEALED_GRADE_SCOPE, SEALED_PRINT_SLUG, isSealedProductId, sealedPrintKey, sealedTypeLabel, sealedTypePhrase, type SealedProductType };

/**
 * Sealed products as first-class catalog items (Dan, Dec 25 ~02:49am):
 * booster packs, booster boxes, ETBs — "individual pack of something,
 * a booster box of something, ETB of something" — cataloged on the site
 * like cards, with sales data, so nobody needs a separate saved search
 * to cover them. The saved-search module was partly papering over
 * sealed product not being in the catalog; catalog it instead.
 *
 * Design (extends the existing catalog, never a parallel one):
 * - A sealed product is one row in data/catalog/sealed.json, keyed by
 *   `sealed-<setId>-<type-slug>` — the same id space as cards, so
 *   every card-shaped path (wishlist entries, favorites, price_sales,
 *   price_history) carries a sealed product unchanged.
 * - One print, one scope: print slug "sealed", grade scope "sealed".
 *   Sealed is not a raw card and never grades — it gets its own scope
 *   so its sales never blend with any card's raw series.
 * - Sales go through the SAME slice-18 funnel as cards
 *   (storeCanonicalSales, same dedupe, same comp engine) keyed to the
 *   sealed item — never blended with card sales.
 * - No image source exists in the catalog for sealed products yet, so
 *   the image is null and the UI renders a product tile (type + set)
 *   instead of inventing a URL. Never guess an image URL.
 */

export type SealedProduct = {
  id: string;
  name: string;
  type: SealedProductType;
  /** Catalog set id, e.g. "swsh7" — resolved to the set live, never denormalized. */
  setId: string;
  /** Packs inside, for display ("36 packs"). 1 for a single pack. */
  packs: number;
};

type SealedFile = { products: SealedProduct[] };


const globalCache = globalThis as unknown as { __charsiSealed?: SealedProduct[] };

/** The sealed catalog, cached like the card catalog. Throws when the file is missing — a sealed page without its catalog is a bug, not an empty state. */
export function getSealedCatalog(): SealedProduct[] {
  if (globalCache.__charsiSealed) return globalCache.__charsiSealed;
  const file = path.join(process.cwd(), "data/catalog/sealed.json");
  if (!fs.existsSync(file)) throw new Error("No sealed catalog file found under data/catalog");
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as SealedFile;
  const products = Array.isArray(parsed.products) ? parsed.products : [];
  globalCache.__charsiSealed = products;
  return products;
}

export function findSealedProduct(id: string): SealedProduct | null {
  if (!isSealedProductId(id)) return null;
  return getSealedCatalog().find((product) => product.id === id) ?? null;
}

/** Set name + release date for a sealed product, resolved from the card catalog's sets — one source of set truth. */
export function sealedSet(product: SealedProduct): { name: string; released: string; code: string } {
  const set = getCatalog().sets.get(product.setId);
  return { name: set?.alias ?? set?.name ?? product.setId, released: set?.released ?? "", code: set?.code ?? "" };
}

/** The display name sellers and collectors use: "Evolving Skies Booster Box". The catalog name already carries it. */
export function sealedDisplayName(product: SealedProduct): string {
  return product.name;
}

/**
 * Pure: one eBay-style keyword query for a sealed product, mirroring
 * buildSoldQuery for cards — the quoted product name (the phrase
 * sellers write: "Evolving Skies Booster Box") + the word "sealed" +
 * minus terms. The full name beats set + type separately: the catalog
 * calls the first set "Base", but sellers write "Base Set", and the
 * quoted name carries the collector wording either way. The minus
 * terms are deliberately conservative: a box title legitimately says
 * "36 packs", so "pack" is never a minus term for a box; a loose pack
 * is often "pulled from booster box", so "box" is never a minus term
 * for a pack. "lot" is always excluded — a lot of boxes is not one
 * box's sale.
 */
export function buildSealedSoldQuery(product: SealedProduct): string {
  const minus =
    product.type === "booster-box"
      ? ["-single", "-loose", "-lot"]
      : product.type === "booster-pack"
        ? ["-lot"]
        : ["-single", "-lot"];
  return [`"${product.name}"`, "sealed", ...minus].join(" ");
}

/** The eBay search URL for a sealed product (same _nkw pattern as the card lanes). */
export function sealedEbaySearchUrl(product: SealedProduct): string {
  return `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(buildSealedSoldQuery(product))}`;
}

const TYPE_SYNONYMS: { type: SealedProductType; phrases: string[] }[] = [
  { type: "elite-trainer-box", phrases: ["elite trainer box", "etb"] },
  { type: "booster-box", phrases: ["booster box"] },
  { type: "booster-bundle", phrases: ["booster bundle", "bundle"] },
  { type: "booster-pack", phrases: ["booster pack"] },
  { type: "collection-box", phrases: ["collection box"] },
];

/**
 * Pure: resolve a sealed product from a listing title or a pasted
 * product name — the link-fed ingestion matcher. A match needs BOTH
 * the set and the product type in the text: "Evolving Skies booster
 * box $400" resolves, "booster box" alone does not (no set), and
 * "Evolving Skies" alone does not (no product). "etb" counts as
 * "elite trainer box". When several products match (a bundle and a
 * box in one title), the longest type phrase wins; a tie is no match
 * rather than a guess.
 */
export function resolveSealedProductFromTitle(title: string): SealedProduct | null {
  const text = ` ${normalize(title)} `;
  if (!text.trim()) return null;
  const products = getSealedCatalog();
  let best: SealedProduct | null = null;
  let bestScore = 0;
  for (const product of products) {
    const { name: setName } = sealedSet(product);
    const setTokens = normalize(setName).split(" ").filter(Boolean);
    // Padded match only: a bare substring would let "set" match
    // "sunset" and "151" match "1512". The text is padded on both
    // sides, so edge tokens match too.
    if (setTokens.length === 0 || !setTokens.every((token) => text.includes(` ${token} `))) continue;
    const synonyms = TYPE_SYNONYMS.find((entry) => entry.type === product.type)?.phrases ?? [sealedTypePhrase(product.type).toLowerCase()];
    const matched = synonyms.filter((phrase) => text.includes(phrase));
    if (matched.length === 0) continue;
    const score = Math.max(...matched.map((phrase) => phrase.length));
    if (score > bestScore) {
      best = product;
      bestScore = score;
    } else if (score === bestScore && best && best.id !== product.id) {
      best = null;
    }
  }
  return best;
}

/**
 * A sealed product in the shape wishlist/collection views already
 * render (PublicCard): name, set, release date, no number, no image.
 * The tile renders from the name + type instead of a photo — the
 * catalog has no sealed images yet, and a guessed URL would 404.
 */
export function sealedToPublic(product: SealedProduct): PublicCard {
  const set = sealedSet(product);
  return {
    id: product.id,
    name: product.name,
    supertype: "Sealed product",
    subtypes: [sealedTypeLabel(product.type)],
    hp: "",
    types: [],
    setId: product.setId,
    setName: set.name,
    setCode: set.code,
    series: "",
    number: "",
    printedTotal: 0,
    rarity: sealedTypeLabel(product.type),
    artist: "",
    dex: null,
    regulation: "",
    small: "",
    large: "",
    attacks: [],
    standard: "",
    expanded: "",
    releaseDate: set.released,
    symbol: "",
    language: "en",
  };
}
