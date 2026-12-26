import { printLabel } from "./prints";
import type { ProductType } from "./product-types";
import type { PublicCard } from "./types";

/**
 * Marketplace records. A listing is one exact print of one card, offered by
 * one seller at one price. An offer is a buyer's proposed price for a
 * listing; an inquiry is a "contact seller" message. All three live in
 * Postgres (see db/migrations/001_marketplace.sql) — never in the local JSON
 * store, which does not survive on Vercel.
 */
export type ListingStatus = "active" | "reserved" | "sold" | "cancelled" | "draft" | "ended";
/** 'raw' / 'graded' for cards; 'other' for non-card products (slice 14) — a download or a service is neither raw nor graded. */
export type ListingKind = "raw" | "graded" | "other";
/** Fixed-price sale, or a Charsi-native auction (feature 3). */
export type ListingType = "fixed" | "auction";

/**
 * A comps snapshot (slice 8, spec §19.3): the recent confirmed sales for
 * this print + grade scope, frozen onto the listing at ingest so the
 * author (and later the buyer) sees what the card actually sold for.
 * Built ONLY from price_sales — confirmed eBay sales via SoldComps —
 * never from pending, unpaid, or unconfirmed sales (§20: internal
 * Charsi sales feed comps only once payment confirms, and that wiring
 * belongs to slice 18, not this one).
 */
export type CompsSnapshot = {
  /** Median confirmed sale, cents. */
  medianCents: number;
  /** Lowest / highest confirmed sale in the window, cents. */
  lowCents: number;
  highCents: number;
  /** How many confirmed sales the median comes from. */
  saleCount: number;
  /** The grade scope the sales are keyed to ('raw' or 'PSA-8'). */
  gradeScope: string;
  /** ISO date the snapshot was taken. */
  asOf: string;
};

/** Where a listing came from (§21): discord / web / an external import. The repo keeps its per-provider values — 'charsi' IS the web source, 'ebay' / 'reddit' are external imports — and this groups them into the §21 vocabulary. */
export type ListingSourceGroup = "discord" | "web" | "external_import";

export function listingSourceGroup(source: string): ListingSourceGroup {
  if (source === "discord") return "discord";
  if (source === "ebay" || source === "reddit" || source === "external_import") return "external_import";
  return "web";
}

/** How a listing was created (§21): 'auto' for a bot-ingested post, 'manual' for a listing a user created themselves. Never conflate with source — a manual Discord listing and an auto-ingested Discord post are both source=discord. */
export type ListingOrigin = "auto" | "manual";

export function isListingOrigin(value: unknown): value is ListingOrigin {
  return value === "auto" || value === "manual";
}

/**
 * One card inside a lot listing (Dec 24): several cards sold together
 * for one price. The lot's own row carries the first card in cardId
 * (photo/search) and the full contents here, in lot_items JSONB.
 */
export type LotItem = {
  cardId: string;
  name: string;
  setName: string;
  number: string;
  printSlug: string;
  kind: ListingKind;
  company: string | null;
  grade: string | null;
  quantity: number;
};

/**
 * Parse a lot_items JSONB value into LotItems. Defensive: anything
 * malformed reads as no lot, never an error and never a guessed card.
 */
export function parseLotItems(value: unknown): LotItem[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const items: LotItem[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") return null;
    const record = entry as Record<string, unknown>;
    if (typeof record.cardId !== "string" || record.cardId === "") return null;
    if (typeof record.name !== "string" || record.name === "") return null;
    items.push({
      cardId: record.cardId,
      name: record.name,
      setName: typeof record.setName === "string" ? record.setName : "",
      number: typeof record.number === "string" ? record.number : "",
      printSlug: typeof record.printSlug === "string" ? record.printSlug : "normal",
      kind: record.kind === "graded" ? "graded" : "raw",
      company: typeof record.company === "string" ? record.company : null,
      grade: typeof record.grade === "string" ? record.grade : null,
      quantity: typeof record.quantity === "number" && record.quantity > 0 ? Math.floor(record.quantity) : 1,
    });
  }
  return items.length > 0 ? items : null;
}

export type ListingRow = {
  id: string;
  sellerId: string;
  sellerName: string;
  sellerAvatar: string | null;
  /**
   * The card, for card listings. "" for non-card products (slice 14) —
   * the DB column is nullable after migration 022 and the store coerces
   * NULL to "" here, so card-only code paths keep working unchanged.
   */
  cardId: string;
  printSlug: string;
  kind: ListingKind;
  company: string | null;
  grade: string | null;
  wear: string | null;
  quantity: number;
  /**
   * The ask for fixed listings. NULL means priceless — a Best Offer
   * listing awaiting a price (migration 031): it shows with no BIN
   * price, takes offers, and cannot check out until the seller sets
   * a price. For auctions this MIRRORS startingBidCents at creation
   * (deliberate dual-use, design Q2) so existing price filters/sorts
   * keep working — it is never a buyable price for an auction; the
   * listing page shows "Starting bid" instead. Never NULL for an
   * auction. Never render a null price as $0.
   */
  priceCents: number | null;
  currency: string;
  notes: string;
  status: ListingStatus;
  /** 'fixed' or 'auction' (feature 3). */
  listingType: ListingType;
  /** When an auction ends; null for fixed listings. Computed server-side at creation. */
  endsAt: string | null;
  /** The auction's starting bid; null for fixed listings. Source of truth for the first bid. */
  startingBidCents: number | null;
  /** Highest bid so far (cache of MAX(auction_bids)); null before the first bid. */
  currentBidCents: number | null;
  /** Discord id of the current highest bidder; null before the first bid. */
  currentBidderId: string | null;
  /** Display name of the current highest bidder at bid time; null before the first bid. */
  currentBidderName: string | null;
  /** Seller-uploaded photos first, then inherited slab photos. Never empty for slice-3 listings. */
  photos: string[];
  /** The slab's cert number, when the listing is graded. */
  certNumber: string | null;
  /** Where the listing came from: 'charsi', or an import source later. */
  source: string;
  /** The original post/listing this was imported from, when source is not 'charsi'. */
  originRef: string | null;
  /**
   * What the listing sells (slice 14, spec §16.3): 'card' is the
   * default — every listing that exists today — or 'digital_download',
   * 'license_key', 'physical_item', 'service'. Same listing model,
   * same checkout, same storefront. Absent on rows read before
   * migration 022; the store defaults those to 'card'.
   */
  productType: ProductType;
  /**
   * The seller's title for a non-card listing (required there — a
   * download or a service has no card name to show). Null for cards,
   * which show the card name. Absent before migration 022.
   */
  title: string | null;
  /**
   * The cards in a lot listing (Dec 24, migration 031). Null for a
   * single-card listing. A lot's cardId is its first card; this is the
   * full contents.
   */
  lotItems: LotItem[] | null;
  /** How the listing was created (§21): 'auto' (bot-ingested) or 'manual' (user-created). Absent on rows read before migration 015 — the column defaults to 'manual' there, and every pre-015 listing was user-created. */
  origin?: ListingOrigin | null;
  /** Comps snapshot at ingest (§19.3), from confirmed sales only. Absent when there were no stored sales to snapshot, or before migration 015. */
  compsSnapshot?: CompsSnapshot | null;
  /**
   * Timestamp-photo verification (slice 9, spec §15.3) — v1. The
   * attested timestamp photo: the photo the author confirmed on publish
   * is a timestamp photo of this card. Null when nothing was attested,
   * or before migration 016. The badge reads this field, NOT
   * timestampVerified.
   */
  timestampPhotoUrl?: string | null;
  /**
   * Automated-check verdict (slice 9 seam, for the follow-up spike).
   * v1: always false — no automated check exists yet, and the badge
   * never reads this. Absent before migration 016.
   */
  timestampVerified?: boolean;
  /** When the automated check last ran, for the follow-up spike. Null in v1. Absent before migration 016. */
  timestampCheckedAt?: string | null;
  createdAt: string;
  updatedAt: string;
};

/** A listing with its card attached for display. `card` is null only when the catalog no longer has the id. */
export type PublicListing = ListingRow & {
  card: PublicCard | null;
  printLabel: string;
  /**
   * The catalog image for this listing's exact print: the holo twin's
   * scan for a holo print, the holo scan for a reverse holo, the flat
   * twin for a non-holo print saved on a holo entry — never the wrong
   * printing's photo (Skyridge Umbreon #32 vs H30). "" when there is
   * no card. The photo ladder's last rung; an own photo or a PSA cert
   * photo still wins.
   */
  catalogImage: string;
};

export type OfferStatus = "open" | "accepted" | "declined" | "withdrawn";

export type OfferRow = {
  id: string;
  listingId: string;
  buyerId: string;
  buyerName: string;
  amountCents: number;
  currency: string;
  message: string;
  status: OfferStatus;
  createdAt: string;
  updatedAt: string;
};

export type InquiryRow = {
  id: string;
  listingId: string;
  buyerId: string;
  buyerName: string;
  message: string;
  createdAt: string;
  /**
   * The on-site thread this inquiry seeded (Dec 25, 2026 — buyer
   * messages as an entry point): one conversation per (listing,
   * buyer, seller), so the listing page can link each message into
   * its thread. Null for inquiries that predate the threads
   * (migration 049) or landed while the thread tables were missing —
   * those render as a plain preview with no thread to open, never a
   * link to a thread that does not exist.
   */
  conversationId: string | null;
};

/**
 * One step in an offer's history (Dec 25, 2026 — counter-offers):
 * the original offer, every counter, and the final decision, each
 * with its amount, its author, and its timestamp. The offers row
 * keeps only the CURRENT amount (updated on each counter, status
 * stays 'open'); this table is the audit trail, and the counter
 * notification dedupes on the event row id, never the offer id.
 */
export type OfferEventKind = "offer" | "counter" | "accepted" | "declined" | "withdrawn";

export type OfferEventRow = {
  id: string;
  offerId: string;
  actorId: string;
  actorRole: "buyer" | "seller";
  kind: OfferEventKind;
  amountCents: number;
  message: string;
  createdAt: string;
};

/** An offer with its latest history step, so the UI knows whose turn it is. */
export type OfferWithTurn = OfferRow & {
  lastEventRole: "buyer" | "seller" | null;
  lastEventAt: string | null;
  lastEventAmountCents: number | null;
};

export const LISTING_STATUSES: ListingStatus[] = ["active", "reserved", "sold", "cancelled", "draft", "ended"];
export const MIN_PRICE_CENTS = 50; // $0.50 — below that, fees eat the sale.
export const MAX_PRICE_CENTS = 10_000_000; // $100,000.
export const MAX_NOTES = 500;
export const MAX_MESSAGE = 1000;

export function listingUrl(id: string): string {
  return `/listings/${id}`;
}

/** Integer cents inside the allowed range, otherwise null. */
export function asPriceCents(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  if (value < MIN_PRICE_CENTS || value > MAX_PRICE_CENTS) return null;
  return value;
}

/** A dollars-and-cents string from a form ("12.50") → integer cents, otherwise null. */
export function dollarsToCents(value: unknown): number | null {
  const text = typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const [whole, cents = ""] = text.split(".");
  const total = Number(whole) * 100 + Number((cents + "00").slice(0, 2));
  return asPriceCents(total);
}

export function asPrintSlug(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return /^[a-z0-9-]{1,40}$/.test(value) ? value : null;
}

export function asNotes(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length <= MAX_NOTES ? trimmed : null;
}

/**
 * A note or message attached to an offer or inquiry: up to 1,000
 * characters. Empty is fine — the offer note is optional (Dec 25:
 * a $5 offer with no note was rejected by the old length >= 1 rule
 * and blamed on the amount). Callers that need a real message —
 * the inquiry route — reject an empty string themselves.
 */
export function asMessage(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length <= MAX_MESSAGE ? trimmed : null;
}

/** Listing photos: 1–6 https URLs, each short enough to be a real link. Order is display order. */
export const MAX_LISTING_PHOTOS = 6;

/**
 * Hosts a listing photo may come from — nothing else. Uploads land on
 * Vercel Blob, slab photos come from PSA's image host, and imported drafts
 * keep their eBay / Reddit / Imgur photos (the detail page PATCHes the
 * whole photo list back through here, imported URLs included, so those
 * hosts have to stay). Any other https host is rejected.
 */
export const ALLOWED_PHOTO_HOSTS = new Set([
  "public.blob.vercel-storage.com",
  "images.psacard.com",
  "i.ebayimg.com",
  "i.redd.it",
  "preview.redd.it",
  "external-preview.redd.it",
  "i.imgur.com",
  "imgur.com",
  "cdn.discordapp.com",
  "media.discordapp.net",
]);

export function asPhotoUrls(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  if (value.length === 0 || value.length > MAX_LISTING_PHOTOS) return null;
  const urls: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") return null;
    const url = entry.trim();
    if (url.length > 2048) return null;
    let host: string;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" || !parsed.pathname || parsed.pathname === "/") return null;
      host = parsed.hostname.toLowerCase();
    } catch {
      return null;
    }
    if (!ALLOWED_PHOTO_HOSTS.has(host)) return null;
    if (!urls.includes(url)) urls.push(url);
  }
  return urls;
}

/** Merge uploaded and inherited photos, uploaded first, deduped, capped. */
export function mergePhotos(uploaded: string[], inherited: string[]): string[] {
  const merged: string[] = [];
  for (const url of [...uploaded, ...inherited]) {
    if (!merged.includes(url)) merged.push(url);
  }
  return merged.slice(0, MAX_LISTING_PHOTOS);
}

/** A photo counts as the seller's own when it isn't hosted on Reddit, Imgur, eBay's CDN, or Discord's CDN — i.e. an upload or a grader's slab image. Drafts imported from Reddit, eBay, or Discord carry only imported photos until the seller adds one. */
const IMPORTED_PHOTO = /^https:\/\/(?:i\.redd\.it|preview\.redd\.it|external-preview\.redd\.it|i\.imgur\.com|imgur\.com|i\.ebayimg\.com|cdn\.discordapp\.com|media\.discordapp\.net)\//i;
export function hasOwnPhoto(photos: readonly string[] | null | undefined): boolean {
  return (photos ?? []).some((url) => typeof url === "string" && url.length > 0 && !IMPORTED_PHOTO.test(url));
}

/** True for a photo that came from an import (Reddit, Imgur, eBay, or Discord) rather than the seller. */
export function isImportedPhoto(url: string): boolean {
  return IMPORTED_PHOTO.test(url);
}

export function asQuantity(value: unknown, max: number): number | null {
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  if (value < 1 || value > max) return null;
  return value;
}

export function isListingStatus(value: unknown): value is ListingStatus {
  return typeof value === "string" && (LISTING_STATUSES as string[]).includes(value);
}

export function publicLabel(listing: ListingRow): string {
  return printLabel(listing.printSlug);
}
