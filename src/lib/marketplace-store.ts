import { getCatalog, toPublic } from "./catalog";
import { dbOne, dbQuery, dbTx } from "./db";
import { printLabel } from "./prints";
import type { InquiryRow, ListingRow, ListingStatus, OfferRow, PublicListing } from "./marketplace";

/**
 * Server-only data access for listings, offers and inquiries. Routes and
 * server components call these; nothing here is imported by client code.
 * Every function throws DatabaseUnavailableError when DATABASE_URL is not
 * set — the caller turns that into a 503 with setup instructions.
 */

const LISTING_COLS = [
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
  `to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"`,
  `to_char(updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt"`,
].join(", ");

const OFFER_COLS = [
  "id",
  'listing_id AS "listingId"',
  'buyer_id AS "buyerId"',
  'buyer_name AS "buyerName"',
  'amount_cents AS "amountCents"',
  "currency",
  "message",
  "status",
  `to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"`,
  `to_char(updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt"`,
].join(", ");

const INQUIRY_COLS = [
  "id",
  'listing_id AS "listingId"',
  'buyer_id AS "buyerId"',
  'buyer_name AS "buyerName"',
  "message",
  `to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"`,
].join(", ");

function toPublicListing(row: ListingRow): PublicListing {
  const catalog = getCatalog();
  const card = catalog.cards.find((entry) => entry.id === row.cardId);
  return {
    ...row,
    card: card ? toPublic(catalog, card) : null,
    printLabel: printLabel(row.printSlug),
  };
}

export async function listListings(filters: {
  cardId?: string;
  printSlug?: string;
  sellerId?: string;
  status?: ListingStatus | "all";
  limit?: number;
  offset?: number;
}): Promise<PublicListing[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  const push = (clause: string, value: unknown) => {
    params.push(value);
    where.push(clause.replace("?", `$${params.length}`));
  };
  if (filters.cardId) push("card_id = ?", filters.cardId);
  if (filters.printSlug) push("print_slug = ?", filters.printSlug);
  if (filters.sellerId) push("seller_id = ?", filters.sellerId);
  if (filters.status && filters.status !== "all") push("status = ?", filters.status);
  const limit = Math.max(1, Math.min(50, filters.limit ?? 24));
  const offset = Math.max(0, filters.offset ?? 0);
  params.push(limit, offset);
  const rows = await dbQuery<ListingRow>(
    `SELECT ${LISTING_COLS} FROM listings ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return rows.map(toPublicListing);
}

export async function getListing(id: string): Promise<PublicListing | null> {
  const row = await dbOne<ListingRow>(`SELECT ${LISTING_COLS} FROM listings WHERE id = $1`, [id]);
  return row ? toPublicListing(row) : null;
}

export async function createListing(input: {
  sellerId: string;
  sellerName: string;
  sellerAvatar: string | null;
  cardId: string;
  printSlug: string;
  kind: "raw" | "graded";
  company: string | null;
  grade: string | null;
  wear: string | null;
  quantity: number;
  priceCents: number;
  notes: string;
}): Promise<PublicListing> {
  const row = await dbOne<ListingRow>(
    `INSERT INTO listings
       (seller_id, seller_name, seller_avatar, card_id, print_slug, kind, company, grade, wear, quantity, price_cents, currency, notes, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'USD', $12, 'active')
     RETURNING ${LISTING_COLS}`,
    [
      input.sellerId,
      input.sellerName,
      input.sellerAvatar,
      input.cardId,
      input.printSlug,
      input.kind,
      input.company,
      input.grade,
      input.wear,
      input.quantity,
      input.priceCents,
      input.notes,
    ],
  );
  if (!row) throw new Error("Listing was not created.");
  return toPublicListing(row);
}

/** Seller-only update. Returns null when the listing is missing, not theirs, or in a terminal state. */
export async function updateListing(
  id: string,
  sellerId: string,
  patch: { priceCents?: number; status?: "active" | "cancelled" },
): Promise<PublicListing | null> {
  const sets: string[] = ["updated_at = now()"];
  const params: unknown[] = [];
  if (patch.priceCents !== undefined) {
    params.push(patch.priceCents);
    sets.push(`price_cents = $${params.length}`);
  }
  if (patch.status !== undefined) {
    params.push(patch.status);
    sets.push(`status = $${params.length}`);
  }
  if (sets.length === 1) return getListing(id);
  params.push(id, sellerId);
  const row = await dbOne<ListingRow>(
    `UPDATE listings SET ${sets.join(", ")} WHERE id = $${params.length - 1} AND seller_id = $${params.length} AND status IN ('active', 'reserved') RETURNING ${LISTING_COLS}`,
    params,
  );
  return row ? toPublicListing(row) : null;
}

export async function listOffers(listingId: string): Promise<OfferRow[]> {
  return dbQuery<OfferRow>(`SELECT ${OFFER_COLS} FROM offers WHERE listing_id = $1 ORDER BY created_at DESC`, [listingId]);
}

export async function listBuyerOffers(buyerId: string): Promise<OfferRow[]> {
  return dbQuery<OfferRow>(`SELECT ${OFFER_COLS} FROM offers WHERE buyer_id = $1 ORDER BY created_at DESC LIMIT 50`, [buyerId]);
}

export async function createOffer(input: {
  listingId: string;
  buyerId: string;
  buyerName: string;
  amountCents: number;
  message: string;
}): Promise<OfferRow> {
  const row = await dbOne<OfferRow>(
    `INSERT INTO offers (listing_id, buyer_id, buyer_name, amount_cents, currency, message, status)
     VALUES ($1, $2, $3, $4, 'USD', $5, 'open') RETURNING ${OFFER_COLS}`,
    [input.listingId, input.buyerId, input.buyerName, input.amountCents, input.message],
  );
  if (!row) throw new Error("Offer was not created.");
  return row;
}

/**
 * Accept one offer: the offer becomes accepted, every other open offer on
 * the listing is declined, and the listing is reserved for that buyer.
 * Declining only touches the one offer. All of it happens in one
 * transaction, and only when the listing belongs to the seller.
 */
export async function decideOffer(
  listingId: string,
  offerId: string,
  sellerId: string,
  decision: "accepted" | "declined",
): Promise<OfferRow | null> {
  return dbTx(async (query) => {
    const mine = await query<ListingRow>("SELECT id, seller_id AS \"sellerId\" FROM listings WHERE id = $1 AND seller_id = $2 AND status = 'active'", [
      listingId,
      sellerId,
    ]);
    if (mine.length === 0) return null;
    const updated = await query<OfferRow>(
      `UPDATE offers SET status = $1, updated_at = now() WHERE id = $2 AND listing_id = $3 AND status = 'open' RETURNING ${OFFER_COLS}`,
      [decision, offerId, listingId],
    );
    if (updated.length === 0) return null;
    if (decision === "accepted") {
      await query("UPDATE offers SET status = 'declined', updated_at = now() WHERE listing_id = $1 AND status = 'open' AND id <> $2", [listingId, offerId]);
      await query("UPDATE listings SET status = 'reserved', updated_at = now() WHERE id = $1", [listingId]);
    }
    return updated[0] as OfferRow;
  });
}

export async function withdrawOffer(listingId: string, offerId: string, buyerId: string): Promise<OfferRow | null> {
  const rows = await dbQuery<OfferRow>(
    `UPDATE offers SET status = 'withdrawn', updated_at = now() WHERE id = $1 AND listing_id = $2 AND buyer_id = $3 AND status = 'open' RETURNING ${OFFER_COLS}`,
    [offerId, listingId, buyerId],
  );
  return rows[0] ?? null;
}

export async function listInquiries(listingId: string): Promise<InquiryRow[]> {
  return dbQuery<InquiryRow>(`SELECT ${INQUIRY_COLS} FROM inquiries WHERE listing_id = $1 ORDER BY created_at DESC`, [listingId]);
}

export async function createInquiry(input: { listingId: string; buyerId: string; buyerName: string; message: string }): Promise<InquiryRow> {
  const row = await dbOne<InquiryRow>(
    `INSERT INTO inquiries (listing_id, buyer_id, buyer_name, message) VALUES ($1, $2, $3, $4) RETURNING ${INQUIRY_COLS}`,
    [input.listingId, input.buyerId, input.buyerName, input.message],
  );
  if (!row) throw new Error("Inquiry was not created.");
  return row;
}
