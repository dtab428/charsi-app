/**
 * Sell-anything catalog (slice 14, spec §16.3): product types beyond
 * cards, on the SAME listing model and the SAME checkout and storefront.
 * Cards stay the default vertical (pokemon_cards, spec §19.3) and the
 * default product type; a seller can list a digital download, a license
 * key, a physical item, or a service alongside cards.
 *
 * Pure module — no DB, no Stripe, no Discord in here, so the rules are
 * unit-testable and the same for every creation path. The type-specific
 * data is deliberately minimal: one field per type, nothing more.
 * A license key / download URL is NEVER logged, never rendered on a
 * listing, and never leaves this module except through the delivery
 * path (src/lib/product-delivery.ts), which only runs after payment
 * confirms.
 */

export const PRODUCT_TYPES = ["card", "digital_download", "license_key", "physical_item", "service"] as const;

export type ProductType = (typeof PRODUCT_TYPES)[number];

/** 'card' or 'digital_download' etc. from untrusted input, otherwise null. */
export function isProductType(value: unknown): value is ProductType {
  return typeof value === "string" && (PRODUCT_TYPES as readonly string[]).includes(value);
}

export function parseProductType(value: unknown): ProductType | null {
  return isProductType(value) ? value : null;
}

export const PRODUCT_TYPE_LABELS: Record<ProductType, string> = {
  card: "Card",
  digital_download: "Digital download",
  license_key: "License key",
  physical_item: "Physical item",
  service: "Service",
};

export function productTypeLabel(productType: ProductType): string {
  return PRODUCT_TYPE_LABELS[productType];
}

/** Max lengths for the type-specific fields. */
export const MAX_PRODUCT_TITLE = 120;
export const MAX_PRODUCT_DETAIL_TEXT = 500;
export const MAX_LICENSE_KEY = 128;
export const MAX_DOWNLOAD_URL = 2048;

/**
 * The minimal type-specific data, stored as one JSONB column
 * (listings.product_details, migration 022). Only the field its type
 * needs is ever set:
 * - digital_download: downloadUrl (https link to the file) + fileName.
 * - license_key: licenseKey — the key itself. Never logged, never shown
 *   on a listing, delivered only through product-delivery.ts.
 * - physical_item: shippingNotes (optional).
 * - service: serviceIncludes — a plain statement of what the buyer gets.
 * - card: nothing — cards carry grade/cert/photos already.
 */
export type ProductDetails = {
  downloadUrl?: string;
  fileName?: string;
  licenseKey?: string;
  shippingNotes?: string;
  serviceIncludes?: string;
};

function asBoundedText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length >= 1 && trimmed.length <= max ? trimmed : null;
}

/** A non-card listing's title: 1–120 characters, otherwise null. */
export function asProductTitle(value: unknown): string | null {
  return asBoundedText(value, MAX_PRODUCT_TITLE);
}

/**
 * Validate untrusted type-specific data for one product type. Returns
 * the cleaned details, or an error naming what is missing. A card
 * ignores any details it is handed — cards carry no product details.
 */
export function parseProductDetails(
  productType: ProductType,
  value: unknown,
): { ok: true; details: ProductDetails } | { ok: false; error: string } {
  if (productType === "card") return { ok: true, details: {} };
  const input = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  if (productType === "digital_download") {
    const downloadUrl = typeof input.downloadUrl === "string" ? input.downloadUrl.trim() : "";
    let host = "";
    try {
      const parsed = new URL(downloadUrl);
      if (parsed.protocol !== "https:") return { ok: false, error: "The download link must be an https URL." };
      host = parsed.hostname;
    } catch {
      return { ok: false, error: "Add the download link for the file — an https URL." };
    }
    if (downloadUrl.length > MAX_DOWNLOAD_URL || !host) return { ok: false, error: "Add the download link for the file — an https URL." };
    const fileName = asBoundedText(input.fileName, MAX_PRODUCT_TITLE);
    return { ok: true, details: { downloadUrl, ...(fileName ? { fileName } : {}) } };
  }
  if (productType === "license_key") {
    const licenseKey = typeof input.licenseKey === "string" ? input.licenseKey.trim() : "";
    if (licenseKey.length < 4 || licenseKey.length > MAX_LICENSE_KEY) {
      return { ok: false, error: "Add the license key — between 4 and 128 characters." };
    }
    return { ok: true, details: { licenseKey } };
  }
  if (productType === "physical_item") {
    const shippingNotes = asBoundedText(input.shippingNotes, MAX_PRODUCT_DETAIL_TEXT);
    return { ok: true, details: shippingNotes ? { shippingNotes } : {} };
  }
  // service
  const serviceIncludes = asBoundedText(input.serviceIncludes, MAX_PRODUCT_DETAIL_TEXT);
  if (!serviceIncludes) {
    return { ok: false, error: "Say plainly what the buyer gets — e.g. “One hour of deck-building help over Discord.”" };
  }
  return { ok: true, details: { serviceIncludes } };
}

/**
 * Fulfillment, kept simple (spec §16.3): a digital download delivers
 * its file on payment confirmation, a license key delivers its key on
 * payment confirmation, a physical item ships like a card, a service
 * has no shipping — buyer and seller coordinate. Nothing delivers
 * before payment confirms; the delivery gate lives in
 * product-delivery.ts, not here.
 */
export type Fulfillment = {
  /** Does the buyer need a shipping address / does the seller ship? */
  needsShipping: boolean;
  /** What payment confirmation delivers: the file, the key, or nothing. */
  deliversOnPayment: "file" | "key" | null;
  /** Plain-language line for the listing and the order page. */
  buyerLine: string;
};

export function fulfillmentForProductType(productType: ProductType, details?: ProductDetails | null): Fulfillment {
  switch (productType) {
    case "digital_download":
      return {
        needsShipping: false,
        deliversOnPayment: "file",
        buyerLine: "Digital download — your download link appears on the order once payment confirms. No shipping.",
      };
    case "license_key":
      return {
        needsShipping: false,
        deliversOnPayment: "key",
        buyerLine: "License key — your key appears on the order once payment confirms. No shipping.",
      };
    case "physical_item":
      return {
        needsShipping: true,
        deliversOnPayment: null,
        buyerLine: details?.shippingNotes ? `Ships to you. ${details.shippingNotes}` : "Physical item — ships to you, like a card.",
      };
    case "service":
      return {
        needsShipping: false,
        deliversOnPayment: null,
        buyerLine: details?.serviceIncludes
          ? `Service — no shipping. What you get: ${details.serviceIncludes} The seller coordinates with you after payment.`
          : "Service — no shipping. The seller coordinates with you after payment.",
      };
    case "card":
    default:
      return { needsShipping: true, deliversOnPayment: null, buyerLine: "Ships to you." };
  }
}

/** The heading a listing shows: the card name for cards, the seller's title for anything else. */
export function displayTitleForListing(listing: { productType: ProductType; title: string | null; cardName: string | null }): string {
  if (listing.productType !== "card") return listing.title ?? "Item";
  return listing.cardName ?? "Card";
}
