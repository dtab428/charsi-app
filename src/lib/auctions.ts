import type { ListingRow } from "./marketplace";

/**
 * Charsi-native auctions (feature 3) — pure logic, no I/O. Durations,
 * bid increments, minimum bids, and the bid/cancel permission checks
 * live here so they are unit-testable without a database. The DB layer
 * is src/lib/auction-store.ts; routes and pages build on both.
 *
 * Approved decisions (design doc, Q1–Q9): fixed durations 1/3/5/7 days
 * (default 7), separate starting_bid_cents with price_cents mirrored at
 * creation, fixed eBay-style increment table, simple ascending (no
 * proxy), no reserve, hard end (no anti-sniping), no fees in v1.
 */

/** Fixed auction durations, in days. No seller-chosen end time in v1. */
export const AUCTION_DURATIONS = [1, 3, 5, 7] as const;
export type AuctionDurationDays = (typeof AUCTION_DURATIONS)[number];
export const DEFAULT_AUCTION_DURATION_DAYS: AuctionDurationDays = 7;

/**
 * Bid-increment bands, in cents. A raise over the current bid must be
 * at least the increment for the band the current bid sits in.
 * The last band is open-ended (maxCents Infinity).
 */
export const BID_INCREMENTS: readonly { minCents: number; maxCents: number; incrementCents: number }[] = [
  { minCents: 50, maxCents: 99, incrementCents: 5 },
  { minCents: 100, maxCents: 499, incrementCents: 25 },
  { minCents: 500, maxCents: 2499, incrementCents: 50 },
  { minCents: 2500, maxCents: 9999, incrementCents: 100 },
  { minCents: 10000, maxCents: 24999, incrementCents: 250 },
  { minCents: 25000, maxCents: 49999, incrementCents: 500 },
  { minCents: 50000, maxCents: 99999, incrementCents: 1000 },
  { minCents: 100000, maxCents: 249999, incrementCents: 2500 },
  { minCents: 250000, maxCents: 499999, incrementCents: 5000 },
  { minCents: 500000, maxCents: Number.POSITIVE_INFINITY, incrementCents: 10000 },
];

/** Minimum raise over a bid of `currentCents`. Below the $0.50 floor it still returns the lowest band's increment. */
export function bidIncrementCents(currentCents: number): number {
  for (const band of BID_INCREMENTS) {
    if (currentCents >= band.minCents && currentCents <= band.maxCents) return band.incrementCents;
  }
  return currentCents < BID_INCREMENTS[0].minCents ? BID_INCREMENTS[0].incrementCents : BID_INCREMENTS[BID_INCREMENTS.length - 1].incrementCents;
}

/**
 * Lowest amount a bid may be. The first bid's minimum is the starting
 * bid itself (no increment added); after that, current bid + increment.
 */
export function nextMinimumBid(currentBidCents: number | null, startingBidCents: number): number {
  if (currentBidCents === null) return startingBidCents;
  return currentBidCents + bidIncrementCents(currentBidCents);
}

/** One of the fixed durations (1|3|5|7), otherwise null. */
export function asAuctionDurationDays(value: unknown): AuctionDurationDays | null {
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  return (AUCTION_DURATIONS as readonly number[]).includes(value) ? (value as AuctionDurationDays) : null;
}

/** When an auction of `durationDays` ends, counted from `now` (server-side; never trust a client-supplied timestamp). */
export function auctionEndsAt(durationDays: number, now: Date = new Date()): Date {
  return new Date(now.getTime() + durationDays * 24 * 60 * 60 * 1000);
}

/**
 * True when an auction is over: its end time has passed while still
 * active, or it already closed (ended with no bids, reserved for a
 * winner, or sold). Fixed listings are never "auction-ended". A
 * cancelled auction is its own terminal state, not an ended one.
 */
export function isAuctionEnded(
  listing: Pick<ListingRow, "listingType" | "status" | "endsAt">,
  now: Date = new Date(),
): boolean {
  if (listing.listingType !== "auction") return false;
  if (listing.status === "ended" || listing.status === "reserved" || listing.status === "sold") return true;
  if (!listing.endsAt) return false;
  const ends = Date.parse(listing.endsAt);
  return Number.isFinite(ends) && now.getTime() >= ends;
}

export type CanBidResult = { ok: true } | { ok: false; reason: "not-auction" | "not-active" | "ended" | "own-listing" | "signed-out" };

/**
 * Pure: may this user bid on this listing right now? Checks type,
 * sign-in, status, end time, and seller — but NOT the bid amount;
 * the minimum is nextMinimumBid() and is enforced by placeBid.
 */
export function canBid(
  listing: Pick<ListingRow, "listingType" | "status" | "sellerId" | "endsAt">,
  userId: string | null,
  now: Date = new Date(),
): CanBidResult {
  if (listing.listingType !== "auction") return { ok: false, reason: "not-auction" };
  if (!userId) return { ok: false, reason: "signed-out" };
  if (listing.status !== "active") return { ok: false, reason: "not-active" };
  if (isAuctionEnded(listing, now)) return { ok: false, reason: "ended" };
  if (listing.sellerId === userId) return { ok: false, reason: "own-listing" };
  return { ok: true };
}

/**
 * Pure: may this user cancel this auction? Only the seller, only while
 * the auction is active, and only before the first bid — bids are
 * binding, so a seller can't pull a card that is bidding (design Q7).
 */
export function canCancelAuction(
  listing: Pick<ListingRow, "listingType" | "status" | "sellerId" | "currentBidCents">,
  userId: string | null,
): boolean {
  if (!userId) return false;
  if (listing.listingType !== "auction") return false;
  if (listing.status !== "active") return false;
  if (listing.sellerId !== userId) return false;
  return listing.currentBidCents === null;
}

/**
 * Pure: may this user convert this listing to an auction? (Dec 25,
 * 2026 — Dan: every listing starts fixed / Best Offer; converting is
 * just a type change.) Only the seller, only a fixed-price card
 * listing, only while active. Drafts publish first, then convert;
 * sold / reserved / cancelled / ended never convert; an auction is
 * already an auction. The previous price does not carry over — the
 * seller sets a fresh starting bid + duration at conversion.
 */
export function canConvertToAuction(
  listing: Pick<ListingRow, "listingType" | "status" | "sellerId" | "productType">,
  userId: string | null,
): boolean {
  if (!userId) return false;
  if (listing.listingType !== "fixed") return false;
  if (listing.status !== "active") return false;
  if (listing.sellerId !== userId) return false;
  return listing.productType === "card";
}

/** Milliseconds until `endsAt`, clamped at 0; 0 when there is no end time or it doesn't parse. */
export function timeLeftMs(endsAt: string | Date | null | undefined, now: Date = new Date()): number {
  if (!endsAt) return 0;
  const ends = endsAt instanceof Date ? endsAt.getTime() : Date.parse(endsAt);
  if (!Number.isFinite(ends)) return 0;
  return Math.max(0, ends - now.getTime());
}

/**
 * Human countdown for a listing tile or the detail page: "2d 4h", "3h 12m",
 * "45m", "12s". Zero or negative means the auction is over.
 */
export function formatTimeLeft(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "Ended";
  const totalSeconds = Math.floor(ms / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return `${seconds}s`;
}

/**
 * eBay-style masking for the public bid history: the seller sees full
 * names, everyone else sees "D***n" — and a bidder always sees their own
 * name unmasked (the route decides that; this only shapes the string).
 */
export function maskBidderName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length <= 1) return trimmed;
  return `${trimmed[0]}***${trimmed[trimmed.length - 1]}`;
}

/** One row of auction_bids: a binding bid on an auction listing. */
export type AuctionBidRow = {
  id: string;
  listingId: string;
  bidderId: string;
  bidderName: string;
  amountCents: number;
  createdAt: string;
};
