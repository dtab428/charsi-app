import { printLabel } from "./prints";
import type { PublicCard } from "./types";

/**
 * Marketplace records. A listing is one exact print of one card, offered by
 * one seller at one price. An offer is a buyer's proposed price for a
 * listing; an inquiry is a "contact seller" message. All three live in
 * Postgres (see db/migrations/001_marketplace.sql) — never in the local JSON
 * store, which does not survive on Vercel.
 */
export type ListingStatus = "active" | "reserved" | "sold" | "cancelled";
export type ListingKind = "raw" | "graded";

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
  priceCents: number;
  currency: string;
  notes: string;
  status: ListingStatus;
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

export const LISTING_STATUSES: ListingStatus[] = ["active", "reserved", "sold", "cancelled"];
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
