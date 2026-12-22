import { printLabel } from "./prints";
import type { PublicCard } from "./types";

/**
 * Marketplace records. A listing is one exact print of one card, offered by
 * one seller at one price. An offer is a buyer's proposed price for a
 * listing; an inquiry is a "contact seller" message. All three live in
 * Postgres (see db/migrations/001_marketplace.sql) — never in the local JSON
 * store, which does not survive on Vercel.
 */
export type ListingStatus = "active" | "reserved" | "sold" | "cancelled" | "draft" | "ended";
export type ListingKind = "raw" | "graded";
/** Fixed-price sale, or a Charsi-native auction (feature 3). */
export type ListingType = "fixed" | "auction";

export type ListingRow = {
  id: string;
  sellerId: string;
  sellerName: string;
  sellerAvatar: string | null;
  cardId: string;
  printSlug: string;
  kind: ListingKind;
  company: string | null;
  grade: string | null;
  wear: string | null;
  quantity: number;
  /**
   * The ask for fixed listings. For auctions this MIRRORS
   * startingBidCents at creation (deliberate dual-use, design Q2) so
   * existing price filters/sorts keep working — it is never a buyable
   * price for an auction; the listing page shows "Starting bid" instead.
   */
  priceCents: number;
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
  createdAt: string;
  updatedAt: string;
};

/** A listing with its card attached for display. `card` is null only when the catalog no longer has the id. */
export type PublicListing = ListingRow & {
  card: PublicCard | null;
  printLabel: string;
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

export function asMessage(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length >= 1 && trimmed.length <= MAX_MESSAGE ? trimmed : null;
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
