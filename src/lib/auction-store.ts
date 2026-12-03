import { nextMinimumBid, type AuctionBidRow } from "./auctions";
import { dbOne, dbQuery, dbTx } from "./db";
import type { ListingRow } from "./marketplace";

/**
 * Server-only data access for Charsi-native auctions (feature 3).
 * Routes and the cron sweep call these; nothing here is imported by
 * client code. Every function throws DatabaseUnavailableError when
 * DATABASE_URL is not set — the caller turns that into a 503 with setup
 * instructions. Until migration 008 is applied the auction_bids table
 * and the new listings columns do not exist; callers guard with
 * isAuctionsNotSetupError so a missing setup skips instead of failing.
 *
 * Bids are binding, ascending, time-bound — NOT offers. See the design
 * doc (~/workspace/charsi-auctions-design.md, Q1–Q10).
 */

/**
 * The listing columns, mirroring LISTING_COLS in marketplace-store.ts
 * (same columns, same to_char formats) so placeBid can return the
 * updated listing and listReservedAuctions can return full rows.
 * Keep the two lists in sync.
 */
const AUCTION_LISTING_COLS = [
  "id",
  'seller_id AS "sellerId"',
  'seller_name AS "sellerName"',
  'seller_avatar AS "sellerAvatar"',
  'card_id AS "cardId"',
  'print_slug AS "printSlug"',
  "kind",
  "company",
  "grade",
  "wear",
  "quantity",
  'price_cents AS "priceCents"',
  "currency",
  "notes",
  "status",
  'listing_type AS "listingType"',
  `to_char(ends_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "endsAt"`,
  'starting_bid_cents AS "startingBidCents"',
  'current_bid_cents AS "currentBidCents"',
  'current_bidder_id AS "currentBidderId"',
  'current_bidder_name AS "currentBidderName"',
  "photos",
  'cert_number AS "certNumber"',
  "source",
  'origin_ref AS "originRef"',
  `to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"`,
  `to_char(updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt"`,
].join(", ");

const BID_COLS = [
  "id",
  'listing_id AS "listingId"',
  'bidder_id AS "bidderId"',
  'bidder_name AS "bidderName"',
  'amount_cents AS "amountCents"',
  `to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"`,
].join(", ");

/** The listing fields placeBid needs, locked FOR UPDATE inside the transaction. */
type BidListingRow = Pick<
  ListingRow,
  "id" | "sellerId" | "listingType" | "status" | "endsAt" | "startingBidCents" | "currentBidCents" | "currentBidderId" | "currentBidderName"
>;

const BID_LISTING_COLS = [
  "id",
  'seller_id AS "sellerId"',
  'listing_type AS "listingType"',
  "status",
  `to_char(ends_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "endsAt"`,
  'starting_bid_cents AS "startingBidCents"',
  'current_bid_cents AS "currentBidCents"',
  'current_bidder_id AS "currentBidderId"',
  'current_bidder_name AS "currentBidderName"',
].join(", ");

export type PlaceBidResult =
  | {
      ok: true;
      bid: AuctionBidRow;
      listing: ListingRow;
      /** The previous highest bidder, when this bid displaced one — the outbid-email recipient. Null on the first bid. */
      outbid: { bidderId: string; bidderName: string; amountCents: number } | null;
    }
  | {
      ok: false;
      reason: "not-found" | "not-auction" | "not-active" | "own-listing" | "below-minimum" | "ended";
      /** The lowest acceptable bid, only on below-minimum. */
      minimumCents?: number;
    };

/**
 * Place a bid. One transaction: the listing row is locked FOR UPDATE so
 * concurrent bids serialize, the end time is re-checked inside the
 * transaction (a bid landing in the same second as the close cannot slip
 * through), and the bid insert + cached-current-bid update land together.
 * When the auction already ended but nobody closed it yet, the close
 * happens here in the same transaction and the bid is rejected as ended.
 */
export async function placeBid(
  listingId: string,
  bidder: { id: string; name: string },
  amountCents: number,
): Promise<PlaceBidResult> {
  if (!bidder.id || !bidder.name) throw new Error("A bid needs a bidder id and name.");
  return dbTx(async (query) => {
    const rows = await query<BidListingRow>(`SELECT ${BID_LISTING_COLS} FROM listings WHERE id = $1 FOR UPDATE`, [listingId]);
    const listing = rows[0];
    if (!listing) return { ok: false, reason: "not-found" } as const;
    if (listing.listingType !== "auction") return { ok: false, reason: "not-auction" } as const;
    if (listing.status !== "active") return { ok: false, reason: "not-active" } as const;
    const now = new Date();
    if (listing.endsAt && Date.parse(listing.endsAt) <= now.getTime()) {
      // Lazy close: nobody closed this auction yet, so close it here
      // (same transaction, row already locked) and reject the bid.
      const outcome = auctionCloseOutcome(listing.currentBidCents);
      await query("UPDATE listings SET status = $1, updated_at = now() WHERE id = $2", [outcome, listingId]);
      return { ok: false, reason: "ended" } as const;
    }
    if (listing.sellerId === bidder.id) return { ok: false, reason: "own-listing" } as const;
    const minimumCents = nextMinimumBid(listing.currentBidCents, listing.startingBidCents ?? 0);
    if (!Number.isInteger(amountCents) || amountCents < minimumCents) {
      return { ok: false, reason: "below-minimum", minimumCents } as const;
    }
    const outbid =
      listing.currentBidderId !== null && listing.currentBidderId !== bidder.id && listing.currentBidCents !== null
        ? { bidderId: listing.currentBidderId, bidderName: listing.currentBidderName ?? "", amountCents: listing.currentBidCents }
        : null;
    const bidRows = await query<AuctionBidRow>(
      `INSERT INTO auction_bids (listing_id, bidder_id, bidder_name, amount_cents) VALUES ($1, $2, $3, $4) RETURNING ${BID_COLS}`,
      [listingId, bidder.id, bidder.name, amountCents],
    );
    const bid = bidRows[0];
    if (!bid) throw new Error("The bid didn’t save.");
    const updated = await query<ListingRow>(
      `UPDATE listings SET current_bid_cents = $1, current_bidder_id = $2, current_bidder_name = $3, updated_at = now() WHERE id = $4 RETURNING ${AUCTION_LISTING_COLS}`,
      [amountCents, bidder.id, bidder.name, listingId],
    );
    const updatedListing = updated[0];
    if (!updatedListing) throw new Error("The bid didn’t save.");
    return { ok: true, bid, listing: updatedListing, outbid } as const;
  });
}

export type CloseAuctionResult = {
  closed: true;
  listingId: string;
  outcome: "ended" | "reserved";
  /** Winner of a reserved auction (the current bidder at close). */
  winnerId?: string;
  winnerName?: string;
  /** Winning bid in cents, on a reserved auction. */
  amountCents?: number;
};

/**
 * Close one auction that has passed its end time. A single atomic
 * UPDATE — whoever wins the row wins the close, so lazy close and the
 * sweep can race safely; the loser re-reads the closed state. Returns
 * null when there is nothing to close (not an auction, not active, not
 * yet ended, or already closed) — closing twice changes nothing the
 * second time. With bids the listing reserves for the winner; without
 * bids it ends.
 *
 * FEE SEAM (design Q9): v1 auctions are fee-free — no fee code, no fee
 * column, no fee math anywhere in the auction flow. When the fee model
 * lands, this is the ONE place it hooks in: closeAuction is the only
 * function that knows the final price and the winner, so a future
 * recordSale({ listingId, finalCents, buyerId, sellerId }) call goes
 * here. Nothing else in the auction flow needs to know about fees.
 */
export async function closeAuction(listingId: string): Promise<CloseAuctionResult | null> {
  const row = await dbOne<{
    id: string;
    currentBidCents: number | null;
    currentBidderId: string | null;
    currentBidderName: string | null;
  }>(
    `UPDATE listings
       SET status = CASE WHEN current_bid_cents IS NULL THEN 'ended' ELSE 'reserved' END, updated_at = now()
     WHERE id = $1 AND listing_type = 'auction' AND status = 'active' AND ends_at <= now()
     RETURNING id, current_bid_cents AS "currentBidCents", current_bidder_id AS "currentBidderId", current_bidder_name AS "currentBidderName"`,
    [listingId],
  );
  if (!row) return null;
  const outcome = auctionCloseOutcome(row.currentBidCents);
  if (outcome === "reserved") {
    return {
      closed: true,
      listingId: row.id,
      outcome,
      winnerId: row.currentBidderId ?? undefined,
      winnerName: row.currentBidderName ?? undefined,
      amountCents: row.currentBidCents ?? undefined,
    };
  }
  return { closed: true, listingId: row.id, outcome };
}

/** Bid history for a listing, newest first. */
export async function listBids(listingId: string): Promise<AuctionBidRow[]> {
  return dbQuery<AuctionBidRow>(`SELECT ${BID_COLS} FROM auction_bids WHERE listing_id = $1 ORDER BY created_at DESC`, [listingId]);
}

/**
 * Close up to 50 active auctions that have passed their end time — the
 * daily sweep backstop (design Q8). Returns one result per auction
 * actually closed. Lazy close on read does the real work; this covers
 * auctions nobody viewed after they ended.
 */
export async function sweepExpiredAuctions(): Promise<CloseAuctionResult[]> {
  const rows = await dbQuery<{ id: string }>(
    `SELECT id FROM listings WHERE listing_type = 'auction' AND status = 'active' AND ends_at <= now() ORDER BY ends_at ASC LIMIT 50`,
    [],
  );
  const closed: CloseAuctionResult[] = [];
  for (const row of rows) {
    const result = await closeAuction(row.id);
    if (result) closed.push(result);
  }
  return closed;
}

/**
 * Reserved auctions — winners waiting on the seller to confirm the sale
 * (or release a non-paying winner). The cron reminders (design Q7) read
 * this list; it does NOT auto-flip anything.
 */
export async function listReservedAuctions(): Promise<ListingRow[]> {
  return dbQuery<ListingRow>(
    `SELECT ${AUCTION_LISTING_COLS} FROM listings WHERE listing_type = 'auction' AND status = 'reserved' ORDER BY updated_at DESC`,
    [],
  );
}

/** Pure: an auction with no bids ends with no winner; with bids it reserves for the winner. Used by closeAuction and its tests. */
export function auctionCloseOutcome(currentBidCents: number | null): "ended" | "reserved" {
  return currentBidCents === null ? "ended" : "reserved";
}

/** True when a Postgres error means the auctions setup isn't there yet (migration 008 not applied): missing table (42P01) or missing column (42703). Same pattern as ebay-verify's isMissingTableError. */
export function isAuctionsNotSetupError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    ((error as { code?: unknown }).code === "42P01" || (error as { code?: unknown }).code === "42703")
  );
}
