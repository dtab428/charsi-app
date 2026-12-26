import { dbOne, dbQuery, isDbNotSetupError } from "./db";
import type { ListingWatch, ListingWatchStore, NewListingWatch } from "./ebay-listing-watch";

/**
 * The listing-watch store (migration 054). Best-effort degrade: a
 * missing table (42P01 — migration not applied yet) reads as "no
 * watches" and writes as null, so the site keeps working until Dan
 * applies it — the callers say the table is not applied yet instead
 * of crashing. Any other DB error still throws, so a real outage
 * stays visible.
 */

type Row = {
  id: string;
  user_id: string;
  ebay_item_id: string;
  listing_url: string;
  title: string;
  image_url: string | null;
  listed_at: string | null;
  ends_at: string | null;
  current_price_cents: number | null;
  currency: string;
  bid_count: number | null;
  card_id: string | null;
  card_name: string | null;
  print_slug: string | null;
  grade_company: string | null;
  grade: string | null;
  max_bid_cents: number | null;
  status: string;
  last_checked_at: string | null;
  last_error: string | null;
  consecutive_failures: number;
  notified_1h: boolean;
  notified_15m: boolean;
  notified_5m: boolean;
  notified_passed_max: boolean;
  notified_ended: boolean;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
};

function toWatch(row: Row): ListingWatch {
  return {
    id: row.id,
    userId: row.user_id,
    ebayItemId: row.ebay_item_id,
    listingUrl: row.listing_url,
    title: row.title,
    imageUrl: row.image_url,
    listedAt: row.listed_at,
    endsAt: row.ends_at,
    currentPriceCents: row.current_price_cents,
    currency: row.currency,
    bidCount: row.bid_count,
    cardId: row.card_id,
    cardName: row.card_name,
    printSlug: row.print_slug,
    gradeCompany: row.grade_company,
    grade: row.grade,
    maxBidCents: row.max_bid_cents,
    status: row.status === "ended" ? "ended" : row.status === "cancelled" ? "cancelled" : "active",
    lastCheckedAt: row.last_checked_at,
    lastError: row.last_error,
    consecutiveFailures: row.consecutive_failures,
    notified1h: row.notified_1h,
    notified15m: row.notified_15m,
    notified5m: row.notified_5m,
    notifiedPassedMax: row.notified_passed_max,
    notifiedEnded: row.notified_ended,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    closedAt: row.closed_at,
  };
}

const COLUMNS =
  "id, user_id, ebay_item_id, listing_url, title, image_url, listed_at, ends_at, current_price_cents, currency, bid_count, card_id, card_name, print_slug, grade_company, grade, max_bid_cents, status, last_checked_at, last_error, consecutive_failures, notified_1h, notified_15m, notified_5m, notified_passed_max, notified_ended, created_at, updated_at, closed_at";

export const defaultListingWatchStore: ListingWatchStore = {
  async listActive(limit: number): Promise<ListingWatch[]> {
    try {
      const rows = await dbQuery<Row>(
        `SELECT ${COLUMNS} FROM ebay_listing_watches WHERE status = 'active' ORDER BY ends_at ASC NULLS LAST, created_at ASC LIMIT $1`,
        [Math.max(1, Math.min(100, Math.floor(limit)))],
      );
      return rows.map(toWatch);
    } catch (error) {
      if (isDbNotSetupError(error)) return [];
      throw error;
    }
  },

  async listForUser(userId: string): Promise<ListingWatch[]> {
    try {
      const rows = await dbQuery<Row>(
        `SELECT ${COLUMNS} FROM ebay_listing_watches WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
        [userId],
      );
      return rows.map(toWatch);
    } catch (error) {
      if (isDbNotSetupError(error)) return [];
      throw error;
    }
  },

  async getActive(userId: string, ebayItemId: string): Promise<ListingWatch | null> {
    try {
      const row = await dbOne<Row>(
        `SELECT ${COLUMNS} FROM ebay_listing_watches WHERE user_id = $1 AND ebay_item_id = $2 AND status = 'active' LIMIT 1`,
        [userId, ebayItemId],
      );
      return row ? toWatch(row) : null;
    } catch (error) {
      if (isDbNotSetupError(error)) return null;
      throw error;
    }
  },

  async create(input: NewListingWatch): Promise<ListingWatch | null> {
    try {
      const row = await dbOne<Row>(
        `INSERT INTO ebay_listing_watches
           (user_id, ebay_item_id, listing_url, title, image_url, listed_at, ends_at, current_price_cents, currency, bid_count, card_id, card_name, print_slug, grade_company, grade, max_bid_cents)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
         RETURNING ${COLUMNS}`,
        [
          input.userId,
          input.ebayItemId,
          input.listingUrl,
          input.title,
          input.imageUrl,
          input.listedAt,
          input.endsAt,
          input.currentPriceCents,
          input.currency,
          input.bidCount,
          input.cardId,
          input.cardName,
          input.printSlug,
          input.gradeCompany,
          input.grade,
          input.maxBidCents,
        ],
      );
      return row ? toWatch(row) : null;
    } catch (error) {
      if (isDbNotSetupError(error)) return null;
      throw error;
    }
  },

  async update(id: string, patch: Partial<ListingWatch>): Promise<ListingWatch | null> {
    const sets: string[] = [];
    const params: unknown[] = [];
    const push = (column: string, value: unknown) => {
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    };
    if (patch.currentPriceCents !== undefined) push("current_price_cents", patch.currentPriceCents);
    if (patch.bidCount !== undefined) push("bid_count", patch.bidCount);
    if (patch.endsAt !== undefined) push("ends_at", patch.endsAt);
    if (patch.maxBidCents !== undefined) push("max_bid_cents", patch.maxBidCents);
    if (patch.lastCheckedAt !== undefined) push("last_checked_at", patch.lastCheckedAt);
    if (patch.lastError !== undefined) push("last_error", patch.lastError);
    if (patch.consecutiveFailures !== undefined) push("consecutive_failures", patch.consecutiveFailures);
    if (patch.notified1h !== undefined) push("notified_1h", patch.notified1h);
    if (patch.notified15m !== undefined) push("notified_15m", patch.notified15m);
    if (patch.notified5m !== undefined) push("notified_5m", patch.notified5m);
    if (patch.notifiedPassedMax !== undefined) push("notified_passed_max", patch.notifiedPassedMax);
    if (patch.notifiedEnded !== undefined) push("notified_ended", patch.notifiedEnded);
    if (patch.status !== undefined) push("status", patch.status);
    if (patch.closedAt !== undefined) push("closed_at", patch.closedAt);
    if (sets.length === 0) return null;
    push("updated_at", new Date().toISOString());
    params.push(id);
    try {
      const row = await dbOne<Row>(
        `UPDATE ebay_listing_watches SET ${sets.join(", ")} WHERE id = $${params.length} RETURNING ${COLUMNS}`,
        params,
      );
      return row ? toWatch(row) : null;
    } catch (error) {
      if (isDbNotSetupError(error)) return null;
      throw error;
    }
  },
};
