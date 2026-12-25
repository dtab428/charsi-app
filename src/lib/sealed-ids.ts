import { printKey } from "./prints";

/**
 * The pure, client-safe half of the sealed catalog: ids, print slug,
 * grade scope, type labels. No fs, no catalog load — this file is
 * imported by printing.ts, which client components use, so importing
 * the fs-backed sealed.ts here would drag node:fs into the browser
 * bundle and break the build (Turbopack: external modules).
 */

export type SealedProductType =
  | "booster-pack"
  | "booster-box"
  | "elite-trainer-box"
  | "booster-bundle"
  | "collection-box"
  | "other-sealed";

/** The one print slug every sealed product carries. */
export const SEALED_PRINT_SLUG = "sealed";

/** The one grade scope sealed sales are stored under — never "raw". */
export const SEALED_GRADE_SCOPE = "sealed";

const SEALED_ID_PATTERN = /^sealed-[a-z0-9]+-[a-z0-9-]+$/;

/** True when an id is a sealed product id (not a card id). */
export function isSealedProductId(id: string): boolean {
  return SEALED_ID_PATTERN.test(id);
}

/** The price-history / price_sales print key for a sealed product. */
export function sealedPrintKey(productId: string): string {
  return printKey(productId, SEALED_PRINT_SLUG);
}

export function sealedTypeLabel(type: SealedProductType): string {
  switch (type) {
    case "booster-pack":
      return "Booster Pack";
    case "booster-box":
      return "Booster Box";
    case "elite-trainer-box":
      return "Elite Trainer Box";
    case "booster-bundle":
      return "Booster Bundle";
    case "collection-box":
      return "Collection Box";
    case "other-sealed":
      return "Sealed Product";
  }
}

/** The phrase sellers write for this product type in eBay titles. */
export function sealedTypePhrase(type: SealedProductType): string {
  switch (type) {
    case "booster-pack":
      return "Booster Pack";
    case "booster-box":
      return "Booster Box";
    case "elite-trainer-box":
      return "Elite Trainer Box";
    case "booster-bundle":
      return "Booster Bundle";
    case "collection-box":
      return "Collection Box";
    case "other-sealed":
      return "Sealed";
  }
}
