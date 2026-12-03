import { getCatalog, toPublic } from "./catalog";
import { asCertNumber } from "./cert";
import { dbOne, dbQuery, dbTx } from "./db";
import { releaseYear } from "./format";
import { DEFAULT_PAGE_SIZE, GRADE_OPTIONS, GRADING_COMPANIES, PAGE_SIZES, pageMath, type GradingCompany, type ListingFilters } from "./listing-filters";
import { hasOwnPhoto } from "./marketplace";
import { printLabel } from "./prints";
import { isWear } from "./wear";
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
  "photos",
  'cert_number AS "certNumber"',
  "source",
  'origin_ref AS "originRef"',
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

export type ListingPageFilters = ListingFilters & {
  sellerId?: string;
  status?: ListingStatus | "all";
};

export type ListingPage = {
  items: PublicListing[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
};

/**
 * Card ids in the catalog matching a year and/or set filter. The listings
 * table only carries card_id, so year/set narrowing happens here, against
 * the in-memory catalog, and the SQL filters with card_id = ANY(...).
 * Returns null when neither filter is set (no narrowing), and an empty
 * array when the combination matches no card at all.
 */
function candidateCardIds(year: number | undefined, setId: string | undefined): string[] | null {
  if (year === undefined && setId === undefined) return null;
  const catalog = getCatalog();
  const ids: string[] = [];
  for (const card of catalog.cards) {
    if (setId !== undefined && card.set !== setId) continue;
    if (year !== undefined) {
      const set = catalog.sets.get(card.set);
      if (!set || releaseYear(set.released) !== String(year)) continue;
    }
    ids.push(card.id);
  }
  return ids;
}

/**
 * Paginated listings for the /listings browse page and the API. Same
 * filters as listListings, plus the browse filters (year, set, kind,
 * company, grade, price range). Invalid page/pageSize fall back to the
 * defaults and the page clamps to the last page — never an error, never
 * an empty page when results exist.
 */
export async function listListingsPage(filters: ListingPageFilters, page: number, pageSize: number): Promise<ListingPage> {
  const size = (PAGE_SIZES as readonly number[]).includes(pageSize) ? pageSize : DEFAULT_PAGE_SIZE;
  const candidates = candidateCardIds(filters.year, filters.setId);
  if (candidates !== null && candidates.length === 0) {
    return { items: [], total: 0, page: 1, pageSize: size, totalPages: 1 };
  }
  const where: string[] = [];
  const params: unknown[] = [];
  const push = (clause: string, value: unknown) => {
    params.push(value);
    where.push(clause.replace("?", `$${params.length}`));
  };
  if (candidates) push("card_id = ANY(?)", candidates);
  if (filters.cardId) push("card_id = ?", filters.cardId);
  if (filters.printSlug) push("print_slug = ?", filters.printSlug);
  if (filters.sellerId) push("seller_id = ?", filters.sellerId);
  if (filters.status && filters.status !== "all") push("status = ?", filters.status);
  if (filters.kind) push("kind = ?", filters.kind);
  if (filters.company) push("company = ?", filters.company);
  if (filters.grade) push("grade = ?", filters.grade);
  if (filters.minPriceCents !== undefined) push("price_cents >= ?", filters.minPriceCents);
  if (filters.maxPriceCents !== undefined) push("price_cents <= ?", filters.maxPriceCents);
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const countRows = await dbQuery<{ total: number }>(`SELECT COUNT(*)::int AS "total" FROM listings ${whereSql}`, params);
  const total = countRows[0]?.total ?? 0;
  const math = pageMath(total, page, size);
  const itemParams = [...params, math.pageSize, math.offset];
  const rows = await dbQuery<ListingRow>(
    `SELECT ${LISTING_COLS} FROM listings ${whereSql} ORDER BY created_at DESC LIMIT $${itemParams.length - 1} OFFSET $${itemParams.length}`,
    itemParams,
  );
  return { items: rows.map(toPublicListing), total: math.total, page: math.page, pageSize: math.pageSize, totalPages: math.totalPages };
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
  photos: string[];
  certNumber: string | null;
  status?: ListingStatus;
  source?: string;
  originRef?: string | null;
}): Promise<PublicListing> {
  const status = input.status ?? "active";
  const source = input.source ?? "charsi";
  const row = await dbOne<ListingRow>(
    `INSERT INTO listings
       (seller_id, seller_name, seller_avatar, card_id, print_slug, kind, company, grade, wear, quantity, price_cents, currency, notes, status, photos, cert_number, source, origin_ref)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'USD', $12, $13, $14, $15, $16, $17)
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
      status,
      input.photos,
      input.certNumber,
      source,
      input.originRef ?? null,
    ],
  );
  if (!row) throw new Error("Listing was not created.");
  return toPublicListing(row);
}

/**
 * Seller-only update. Returns null when the listing is missing, not theirs,
 * or the change isn't allowed. Status transitions:
 *  draft → active (publish; needs at least one seller-owned photo),
 *  draft → cancelled (discard), active/reserved → cancelled,
 *  active/reserved → sold (seller marks it sold).
 * Price changes are allowed while draft, active, or reserved; photo changes
 * while draft, active, or reserved. Sold and cancelled listings never change.
 * Detail edits (wear, kind, company, grade, certNumber) are draft-only:
 * they exist so an imported draft whose condition or grading was read wrong
 * can be fixed on review. A raw copy carries no grading; a graded copy
 * needs a company and a grade, and a cert number must fit the company's
 * shape when one is given.
 */
export async function updateListing(
  id: string,
  sellerId: string,
  patch: { priceCents?: number; status?: "active" | "cancelled" | "sold"; photos?: string[]; wear?: string | null; kind?: "raw" | "graded"; company?: string | null; grade?: string | null; certNumber?: string | null },
): Promise<PublicListing | null> {
  const current = await dbOne<ListingRow>(`SELECT ${LISTING_COLS} FROM listings WHERE id = $1 AND seller_id = $2`, [id, sellerId]);
  if (!current) return null;
  const from = current.status as ListingStatus;
  if (from === "sold" || from === "cancelled") return null;
  if (patch.status !== undefined) {
    const allowed =
      (from === "draft" && (patch.status === "active" || patch.status === "cancelled")) ||
      ((from === "active" || from === "reserved") && (patch.status === "cancelled" || patch.status === "sold"));
    if (!allowed) return null;
    if (patch.status === "active" && from === "draft") {
      const photos = patch.photos ?? (current.photos as string[] | null) ?? [];
      if (!hasOwnPhoto(photos)) return null;
    }
  }
  const editRequested = patch.wear !== undefined || patch.kind !== undefined || patch.company !== undefined || patch.grade !== undefined || patch.certNumber !== undefined;
  if (editRequested && from !== "draft") return null;
  const editSets: { column: string; value: unknown }[] = [];
  if (editRequested) {
    const kind = patch.kind ?? (current.kind as "raw" | "graded");
    if (kind === "raw") {
      if (patch.wear !== undefined && patch.wear !== null && !isWear(patch.wear)) return null;
      editSets.push({ column: "wear", value: patch.wear !== undefined ? patch.wear : (current.wear as string | null) });
      editSets.push({ column: "kind", value: "raw" });
      editSets.push({ column: "company", value: null });
      editSets.push({ column: "grade", value: null });
      editSets.push({ column: "cert_number", value: null });
    } else if (kind === "graded") {
      const company = patch.company !== undefined ? patch.company : current.company;
      const grade = patch.grade !== undefined ? patch.grade : current.grade;
      if (!company || !(GRADING_COMPANIES as string[]).includes(company) || !grade || !GRADE_OPTIONS.includes(grade)) return null;
      if (patch.certNumber !== undefined && patch.certNumber && !asCertNumber(patch.certNumber, company as GradingCompany)) return null;
      editSets.push({ column: "wear", value: null });
      editSets.push({ column: "kind", value: "graded" });
      editSets.push({ column: "company", value: company });
      editSets.push({ column: "grade", value: grade });
      if (patch.certNumber !== undefined) editSets.push({ column: "cert_number", value: patch.certNumber || null });
    } else {
      return null;
    }
  }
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
  if (patch.photos !== undefined) {
    params.push(patch.photos);
    sets.push(`photos = $${params.length}`);
  }
  for (const edit of editSets) {
    params.push(edit.value);
    sets.push(`${edit.column} = $${params.length}`);
  }
  if (sets.length === 1) return toPublicListing(current);
  params.push(id, sellerId);
  const row = await dbOne<ListingRow>(
    `UPDATE listings SET ${sets.join(", ")} WHERE id = $${params.length - 1} AND seller_id = $${params.length} AND status = $${params.length + 1} RETURNING ${LISTING_COLS}`,
    [...params, from],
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
