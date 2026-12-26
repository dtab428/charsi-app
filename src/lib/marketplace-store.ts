import { asAuctionDurationDays, auctionEndsAt } from "./auctions";
import { finalizeExpiredAuctions, finalizeListingRow } from "./auction-notify";
import { getCatalog, toPublic } from "./catalog";
import { asCertNumber } from "./cert";
import { dbOne, dbQuery, dbTx, isDbNotSetupError } from "./db";
import { printScan } from "./facts";
import { releaseYear } from "./format";
import { DEFAULT_PAGE_SIZE, GRADE_OPTIONS, GRADING_COMPANIES, PAGE_SIZES, pageMath, type GradingCompany, type ListingFilters } from "./listing-filters";
import { asPriceCents, hasOwnPhoto, parseLotItems } from "./marketplace";
import { isProductType, type ProductDetails, type ProductType } from "./product-types";
import { printLabel } from "./prints";
import { checkDiscordDraftPublish, PublishBlockedError } from "./timestamp-photo";
import { findSealedProduct, SEALED_PRINT_SLUG } from "./sealed";
import { isWear } from "./wear";
import type { CompsSnapshot, InquiryRow, ListingKind, ListingOrigin, ListingRow, ListingStatus, ListingType, LotItem, OfferEventRow, OfferRow, OfferWithTurn, PublicListing } from "./marketplace";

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

const OFFER_EVENT_COLS = [
  "id",
  'offer_id AS "offerId"',
  'actor_id AS "actorId"',
  'actor_role AS "actorRole"',
  "kind",
  'amount_cents AS "amountCents"',
  "message",
  `to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"`,
].join(", ");

/** The latest history step per offer, for the turn display. Best-effort: a pre-049 database has no offer_events table, so offers read as having no history instead of failing the list. */
async function latestOfferEvents(offerIds: string[]): Promise<Map<string, OfferEventRow>> {
  const out = new Map<string, OfferEventRow>();
  if (offerIds.length === 0) return out;
  try {
    const rows = await dbQuery<OfferEventRow>(
      `SELECT DISTINCT ON (offer_id) ${OFFER_EVENT_COLS} FROM offer_events WHERE offer_id = ANY($1) ORDER BY offer_id, created_at DESC`,
      [offerIds],
    );
    for (const row of rows) out.set(row.offerId, row);
  } catch {
    // No offer_events table yet (migration 049 not applied).
  }
  return out;
}

function toPublicListing(row: ListingRow): PublicListing {
  const catalog = getCatalog();
  const card = catalog.cards.find((entry) => entry.id === row.cardId);
  const pub = card ? toPublic(catalog, card) : null;
  // The catalog fallback must match the listing's print: a holo
  // listing saved on the non-holo number shows the holo twin's scan,
  // never the flat one (Skyridge Umbreon #32 vs H30). The family is
  // the same name in the same set, with each member's public image
  // (which carries the Japanese Limitless fallback when there is no
  // TCGdex art).
  const family = card
    ? catalog.cards
        .filter((other) => other.set === card.set && other.name.toLowerCase() === card.name.toLowerCase())
        .map((other) => {
          const otherPub = toPublic(catalog, other);
          return { id: otherPub.id, rarity: otherPub.rarity, large: otherPub.large };
        })
    : [];
  return {
    ...row,
    // A non-card listing has no card_id (NULL after migration 022) —
    // "" here, so card-only code paths keep working unchanged.
    cardId: row.cardId ?? "",
    // Slice 14 columns are NOT in LISTING_COLS (a pre-022 database
    // would fail the whole read): rows built from the base select
    // default to a card with no title, and getListing / listListings /
    // listListingsPage overwrite both from getProductInfo below.
    productType: row.productType ?? "card",
    title: row.title ?? null,
    // Lot items are NOT in LISTING_COLS either (migration 034): rows
    // built from the base select default to null, and the readers
    // below overwrite from getLotItemsForListings.
    lotItems: row.lotItems ?? null,
    card: pub,
    printLabel: printLabel(row.printSlug),
    catalogImage: pub ? printScan(pub, row.printSlug, family) : "",
  };
}

/**
 * Sample listings (migration 045) never appear as real listings — not
 * in the marketplace, not in My Listings, not on a seller page. The
 * sample listings behind sample orders are status 'sold', so the
 * marketplace (active-only) never sees them anyway; this covers the
 * status-'all' paths (My Listings, seller-page existence checks).
 * Read best-effort: a pre-045 database has no flag and nothing is
 * filtered, the way lot items and product info are read.
 */
export async function getSampleListingIds(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  try {
    const rows = await dbQuery<{ id: string }>(`SELECT id FROM listings WHERE id = ANY($1) AND is_sample`, [ids]);
    return new Set(rows.map((row) => row.id));
  } catch {
    return new Set();
  }
}

/** Pure: drop the listings whose ids are flagged sample. Tested in marketplace-store.test.ts. */
export function withoutSampleListings<T extends { id: string }>(listings: T[], sampleIds: Set<string>): T[] {
  if (sampleIds.size === 0) return listings;
  return listings.filter((listing) => !sampleIds.has(listing.id));
}

/**
 * A listing's product type + title (slice 14, spec §16.3), read
 * best-effort: null when the columns are not there yet (migration 022)
 * or the row is missing. Pre-migration reads as a card — which every
 * pre-022 listing is — never an error.
 */
export async function getProductInfo(id: string): Promise<{ productType: ProductType; title: string | null } | null> {
  try {
    const row = await dbOne<{ product_type: string | null; title: string | null }>(`SELECT product_type, title FROM listings WHERE id = $1`, [id]);
    if (!row) return null;
    return { productType: isProductType(row.product_type) ? row.product_type : "card", title: typeof row.title === "string" ? row.title : null };
  } catch {
    return null;
  }
}

/** Product type + title for a batch of listings (slice 14). Best-effort — an empty map when the columns are not there yet. */
export async function getProductInfoForListings(ids: string[]): Promise<Map<string, { productType: ProductType; title: string | null }>> {
  const out = new Map<string, { productType: ProductType; title: string | null }>();
  if (ids.length === 0) return out;
  try {
    const rows = await dbQuery<{ id: string; product_type: string | null; title: string | null }>(
      `SELECT id, product_type, title FROM listings WHERE id = ANY($1)`,
      [ids],
    );
    for (const row of rows) {
      out.set(row.id, { productType: isProductType(row.product_type) ? row.product_type : "card", title: typeof row.title === "string" ? row.title : null });
    }
  } catch {
    // No product columns until migration 022 is applied.
  }
  return out;
}

/** Attach slice-14 product info to listings already built from the base select. */
async function attachProductInfo(listings: PublicListing[]): Promise<PublicListing[]> {
  const info = await getProductInfoForListings(listings.map((listing) => listing.id));
  if (info.size === 0) return listings;
  for (const listing of listings) {
    const entry = info.get(listing.id);
    if (entry) {
      listing.productType = entry.productType;
      listing.title = entry.title;
    }
  }
  return listings;
}

/**
 * A lot listing's cards (Dec 24, migration 034) — the lot_items JSONB
 * column, read best-effort. A malformed value reads as no lot, never
 * an error; a pre-034 database answers null and the listing renders
 * as a single card.
 */
export async function getLotItems(id: string): Promise<LotItem[] | null> {
  try {
    const row = await dbOne<{ lot_items: unknown }>(`SELECT lot_items FROM listings WHERE id = $1`, [id]);
    return parseLotItems(row?.lot_items ?? null);
  } catch {
    return null;
  }
}

/** Lot items for a batch of listings (Dec 24). Best-effort — an empty map when the column is not there yet. */
export async function getLotItemsForListings(ids: string[]): Promise<Map<string, LotItem[]>> {
  const out = new Map<string, LotItem[]>();
  if (ids.length === 0) return out;
  try {
    const rows = await dbQuery<{ id: string; lot_items: unknown }>(
      `SELECT id, lot_items FROM listings WHERE id = ANY($1) AND lot_items IS NOT NULL`,
      [ids],
    );
    for (const row of rows) {
      const items = parseLotItems(row.lot_items);
      if (items) out.set(row.id, items);
    }
  } catch {
    // No lot_items column until migration 034 is applied.
  }
  return out;
}

/** Attach lot items to listings already built from the base select. */
async function attachLotItems(listings: PublicListing[]): Promise<PublicListing[]> {
  const items = await getLotItemsForListings(listings.map((listing) => listing.id));
  if (items.size === 0) return listings;
  for (const listing of listings) {
    const entry = items.get(listing.id);
    if (entry) listing.lotItems = entry;
  }
  return listings;
}

export async function listListings(filters: {
  cardId?: string;
  printSlug?: string;
  sellerId?: string;
  status?: ListingStatus | "all";
  /** Discord server id — only listings pulled from that server (migration 011). */
  guildId?: string;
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
  if (filters.guildId) push("source_guild_id = ?", filters.guildId);
  const limit = Math.max(1, Math.min(50, filters.limit ?? 24));
  const offset = Math.max(0, filters.offset ?? 0);
  params.push(limit, offset);
  const rows = await dbQuery<ListingRow>(
    `SELECT ${LISTING_COLS} FROM listings ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  // Lazy close (design Q8): an expired auction in this lane closes on
  // read, with its close emails, instead of showing as still active.
  const finalized = await Promise.all(rows.map((row) => finalizeListingRow(row)));
  const listings = finalized.map(toPublicListing);
  // Sample listings never surface as real listings (migration 045).
  const visible = withoutSampleListings(listings, await getSampleListingIds(listings.map((listing) => listing.id)));
  // Slice 14 product type + title, best-effort (see toPublicListing).
  await attachProductInfo(visible);
  // Lot items, best-effort (migration 034).
  return attachLotItems(visible);
}

/**
 * Repost rule (Dec 22, ~10:26pm — "one listing per seller per card"):
 * the seller's newest still-open listing for one exact card identity,
 * or null when they have none. Identity is seller + card + print +
 * kind + company + grade — a PSA 8 and a PSA 9 of the same card are
 * different listings, and so are two prints. Only draft/active rows
 * count: a sold, cancelled, or ended listing is gone, so a repost
 * after it ends starts a fresh listing. Deliberately NOT scoped by
 * source or guild: the rule is one listing per seller per card,
 * wherever the first one came from. Cert numbers are NOT part of the
 * match — the runner checks those (two different certs are two
 * different slabs and must not merge). Returns null, never throws,
 * when the database is not set up yet: the runner then falls through
 * to creating a draft, which is the pre-rule behavior.
 */
export type ExistingSellerListing = {
  id: string;
  status: ListingStatus;
  priceCents: number | null;
  photos: string[];
  certNumber: string | null;
};

export async function findExistingSellerListing(input: {
  sellerId: string;
  cardId: string;
  printSlug: string;
  kind: "raw" | "graded";
  company: string | null;
  grade: string | null;
}): Promise<ExistingSellerListing | null> {
  try {
    const row = await dbOne<{
      id: string;
      status: ListingStatus;
      priceCents: number | null;
      photos: string[] | null;
      certNumber: string | null;
    }>(
      `SELECT id, status, price_cents AS "priceCents", photos, cert_number AS "certNumber"
         FROM listings
        WHERE seller_id = $1 AND card_id = $2 AND print_slug = $3 AND kind = $4
          AND company IS NOT DISTINCT FROM $5
          AND grade IS NOT DISTINCT FROM $6
          AND status IN ('draft', 'active')
        ORDER BY created_at DESC
        LIMIT 1`,
      [input.sellerId, input.cardId, input.printSlug, input.kind, input.company, input.grade],
    );
    if (!row) return null;
    return {
      id: row.id,
      status: row.status,
      priceCents: row.priceCents ?? null,
      photos: Array.isArray(row.photos) ? row.photos.filter((url): url is string => typeof url === "string" && url.length > 0) : [],
      certNumber: row.certNumber ?? null,
    };
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

export async function getListing(id: string): Promise<PublicListing | null> {
  const row = await dbOne<ListingRow>(`SELECT ${LISTING_COLS} FROM listings WHERE id = $1`, [id]);
  if (!row) return null;
  const listing = toPublicListing(await finalizeListingRow(row));
  // Slice 14 product type + title, best-effort (see toPublicListing).
  const product = await getProductInfo(id);
  if (product) {
    listing.productType = product.productType;
    listing.title = product.title;
  }
  // Lot items, best-effort (migration 034).
  const lotItems = await getLotItems(id);
  if (lotItems) listing.lotItems = lotItems;
  // Slice 8 columns (migration 015) read best-effort: a pre-015 database
  // answers null and the listing still renders.
  const origin = await getListingOrigin(id);
  if (origin) listing.origin = origin;
  const compsSnapshot = await getCompsSnapshot(id);
  if (compsSnapshot) listing.compsSnapshot = compsSnapshot;
  // Slice 9 columns (migration 016) read best-effort the same way: a
  // pre-016 database answers null and the listing renders with no badge.
  const timestamp = await getTimestampInfo(id);
  if (timestamp) {
    listing.timestampPhotoUrl = timestamp.timestampPhotoUrl;
    listing.timestampVerified = timestamp.timestampVerified;
    listing.timestampCheckedAt = timestamp.timestampCheckedAt;
  }
  return listing;
}

/**
 * A listing's timestamp-photo state (slice 9, spec §15.3) — the attested
 * timestamp photo, the automated-check verdict (v1: always false), and
 * when the check last ran (v1: null). Null when the columns are not there
 * yet (migration 016) or the row is missing: pre-migration reads as
 * unattested, never an error.
 */
export async function getTimestampInfo(id: string): Promise<{
  timestampPhotoUrl: string | null;
  timestampVerified: boolean;
  timestampCheckedAt: string | null;
} | null> {
  try {
    const row = await dbOne<{
      timestamp_verified: boolean | null;
      timestamp_photo_url: string | null;
      timestamp_checked_at: Date | string | null;
    }>(
      `SELECT timestamp_verified, timestamp_photo_url,
              to_char(timestamp_checked_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS timestamp_checked_at
         FROM listings WHERE id = $1`,
      [id],
    );
    if (!row) return null;
    return {
      timestampPhotoUrl: typeof row.timestamp_photo_url === "string" ? row.timestamp_photo_url : null,
      // v1 never sets this true; read it as false unless the row says otherwise.
      timestampVerified: row.timestamp_verified === true,
      timestampCheckedAt: typeof row.timestamp_checked_at === "string" ? row.timestamp_checked_at : null,
    };
  } catch {
    return null;
  }
}

/**
 * Attested timestamp photos for a batch of listings (slice 9): id →
 * timestamp_photo_url, only for rows that have one. Best-effort — an
 * empty map when the columns are not there yet (migration 016), so
 * Discord alert embeds simply show no badge pre-migration.
 */
export async function getTimestampPhotoUrls(ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  try {
    const rows = await dbQuery<{ id: string; timestamp_photo_url: string | null }>(
      `SELECT id, timestamp_photo_url FROM listings WHERE id = ANY($1) AND timestamp_photo_url IS NOT NULL`,
      [ids],
    );
    for (const row of rows) {
      if (typeof row.timestamp_photo_url === "string" && row.timestamp_photo_url !== "") out.set(row.id, row.timestamp_photo_url);
    }
  } catch {
    // No timestamp columns until migration 016 is applied.
  }
  return out;
}

/**
 * First photo URL per listing (Dec 25, ~01:28am — rich alert content):
 * the listing's own photo is the thumbnail in wishlist/sale alerts,
 * with the catalog art as the fallback when a listing has no photo.
 * Only https URLs are returned; a listing with no usable photo is
 * absent from the map. Best-effort — an empty map pre-migration 001
 * or on any read failure, so alerts degrade to catalog art.
 */
export async function getListingPhotoUrls(ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  try {
    const rows = await dbQuery<{ id: string; photos: unknown }>(`SELECT id, photos FROM listings WHERE id = ANY($1)`, [ids]);
    for (const row of rows) {
      const photos = Array.isArray(row.photos) ? row.photos : [];
      const first = photos.find((photo): photo is string => typeof photo === "string" && /^https?:\/\//.test(photo.trim()));
      if (first) out.set(row.id, first.trim());
    }
  } catch {
    // No photos column yet, or the read failed — alerts fall back.
  }
  return out;
}

/** A listing's origin (§21) — 'auto' or 'manual'. Null when the column is not there yet (migration 015) or the row is missing. */
export async function getListingOrigin(id: string): Promise<ListingOrigin | null> {
  try {
    const row = await dbOne<{ origin: string | null }>(`SELECT origin FROM listings WHERE id = $1`, [id]);
    return row?.origin === "auto" || row?.origin === "manual" ? row.origin : null;
  } catch {
    return null;
  }
}

/** A listing's comps snapshot (§19.3), or null when there is none / the column is not there yet. */
export async function getCompsSnapshot(id: string): Promise<CompsSnapshot | null> {
  try {
    const row = await dbOne<{ comps_snapshot: unknown }>(`SELECT comps_snapshot FROM listings WHERE id = $1`, [id]);
    const value = row?.comps_snapshot;
    if (!value || typeof value !== "object") return null;
    const snapshot = value as Partial<CompsSnapshot>;
    if (typeof snapshot.medianCents !== "number" || typeof snapshot.saleCount !== "number") return null;
    return snapshot as CompsSnapshot;
  } catch {
    return null;
  }
}

/** Store a comps snapshot on a listing. Best-effort — false when the column is not there yet (migration 015). */
export async function setCompsSnapshot(id: string, snapshot: CompsSnapshot): Promise<boolean> {
  try {
    await dbQuery(`UPDATE listings SET comps_snapshot = $2::jsonb WHERE id = $1`, [id, JSON.stringify(snapshot)]);
    return true;
  } catch {
    return false;
  }
}

/**
 * External-import listings whose source status needs re-checking
 * (slice 8, §19.3): eBay imports that are still live on Charsi,
 * stalest-checked first. Empty when the migration 015 columns are not
 * there yet — the sync cron then reports nothing to check.
 */
export async function listExternalListings(limit = 20): Promise<{ id: string; originRef: string | null; status: ListingStatus }[]> {
  try {
    return await dbQuery<{ id: string; originRef: string | null; status: ListingStatus }>(
      `SELECT id, origin_ref AS "originRef", status FROM listings
        WHERE source = 'ebay' AND status IN ('active', 'draft', 'reserved')
        ORDER BY external_checked_at ASC NULLS FIRST, created_at ASC
        LIMIT $1`,
      [Math.max(1, Math.min(50, limit))],
    );
  } catch {
    return [];
  }
}

/** Record the last external status check for a listing. Best-effort — false when the columns are not there yet. */
export async function updateExternalStatus(id: string, status: "live" | "ended" | "unknown"): Promise<boolean> {
  try {
    await dbQuery(`UPDATE listings SET external_status = $2, external_checked_at = now() WHERE id = $1`, [id, status]);
    return true;
  } catch {
    return false;
  }
}

/**
 * An external listing that ended on its source is ended on Charsi too
 * (atomic cross-channel sync, §19.3): one status flip on the single
 * listings table, which both the web marketplace and the Discord views
 * read. Only flips live listings; returns false when nothing changed.
 */
export async function markExternalEnded(id: string): Promise<boolean> {
  try {
    const rows = await dbQuery<{ id: string }>(
      `UPDATE listings SET status = 'ended', external_status = 'ended', external_checked_at = now()
        WHERE id = $1 AND status IN ('active', 'draft', 'reserved')
        RETURNING id`,
      [id],
    );
    return rows.length > 0;
  } catch {
    return false;
  }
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
/** Card ids a year/set filter allows, or null when neither narrows it. An empty array means the filter matches no catalog card at all. Also used by the sold view, where the same set/year narrowing applies to Charsi's own sales. */
export function candidateCardIds(year: number | undefined, setId: string | undefined): string[] | null {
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
  // Lazy close first (design Q8): an auction that expired since the last
  // read closes here, with its close emails, so the count below and the
  // page itself never include it as active.
  await finalizeExpiredAuctions();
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
  if (filters.guildId) push("source_guild_id = ?", filters.guildId);
  if (filters.kind) push("kind = ?", filters.kind);
  if (filters.company) push("company = ?", filters.company);
  if (filters.grade) push("grade = ?", filters.grade);
  if (filters.minPriceCents !== undefined) push("price_cents >= ?", filters.minPriceCents);
  if (filters.maxPriceCents !== undefined) push("price_cents <= ?", filters.maxPriceCents);
  if (filters.listingType) push("listing_type = ?", filters.listingType);
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const countRows = await dbQuery<{ total: number }>(`SELECT COUNT(*)::int AS "total" FROM listings ${whereSql}`, params);
  const total = countRows[0]?.total ?? 0;
  const math = pageMath(total, page, size);
  const itemParams = [...params, math.pageSize, math.offset];
  // "Ending soonest" puts auctions first by end time; fixed listings have
  // no end time and fall to the back in newest-first order.
  const orderBy = filters.sort === "endingSoonest" ? "ends_at ASC NULLS LAST, created_at DESC" : "created_at DESC";
  const rows = await dbQuery<ListingRow>(
    `SELECT ${LISTING_COLS} FROM listings ${whereSql} ORDER BY ${orderBy} LIMIT $${itemParams.length - 1} OFFSET $${itemParams.length}`,
    itemParams,
  );
  const items = rows.map(toPublicListing);
  // Sample listings never surface as real listings (migration 045).
  // The total counts the same page's rows, so it drops by exactly the
  // samples removed from this page; samples are status 'sold', so the
  // active-only marketplace count never includes them in the first place.
  const sampleIds = await getSampleListingIds(items.map((item) => item.id));
  const visible = withoutSampleListings(items, sampleIds);
  // Slice 14 product type + title, best-effort (see toPublicListing).
  await attachProductInfo(visible);
  // Lot items, best-effort (migration 034).
  await attachLotItems(visible);
  return { items: visible, total: total - (items.length - visible.length), page: math.page, pageSize: math.pageSize, totalPages: math.totalPages };
}

export async function createListing(input: {
  sellerId: string;
  sellerName: string;
  sellerAvatar: string | null;
  /**
   * Null for an unmatched draft (Dec 24): the post named no card, so
   * the draft has no card until the seller picks one on review. The
   * listing still renders — card reads null, like a non-card product.
   */
  cardId: string | null;
  printSlug: string;
  kind: ListingKind;
  company: string | null;
  grade: string | null;
  wear: string | null;
  quantity: number;
  /** Null for a priceless (Best Offer) listing — migration 031. Auctions never pass null: price_cents mirrors the starting bid there. */
  priceCents: number | null;
  notes: string;
  photos: string[];
  certNumber: string | null;
  status?: ListingStatus;
  source?: string;
  originRef?: string | null;
  /** Discord server the listing was pulled from (slice 7); null for any other source. */
  sourceGuildId?: string | null;
  /** Discord message the listing was pulled from (slice 7); null for any other source. */
  sourceMessageId?: string | null;
  /** How the listing was created (§21): 'auto' for a bot-ingested post, 'manual' (default) for a user-created listing. */
  origin?: ListingOrigin;
  /** Comps snapshot at ingest (§19.3), from confirmed sales only. */
  compsSnapshot?: CompsSnapshot | null;
  /** The source's live status at import time ('live' for a just-imported eBay listing). Written best-effort with the migration 015 columns. */
  externalStatus?: "live" | "ended" | "unknown";
  /** 'auction' for a Charsi-native auction (feature 3); 'fixed' is the default. */
  listingType?: ListingType;
  /** Auction duration in days (1|3|5|7); required for auctions, ignored for fixed. */
  durationDays?: unknown;
  /** Auction starting bid in cents (min $0.50); required for auctions, ignored for fixed. */
  startingBidCents?: unknown;
  /**
   * What the listing sells (slice 14, spec §16.3): 'card' is the
   * default; anything else is a non-card product created through the
   * manual web flow. The Discord pull stays card-focused — it never
   * sets this.
   */
  productType?: ProductType;
  /** The seller's title for a non-card listing; required there, ignored for cards. */
  title?: string | null;
  /** The minimal type-specific data (see product-types.ts); ignored for cards. */
  productDetails?: ProductDetails | null;
  /** The cards in a lot listing (Dec 24, migration 034). Null for a single-card listing. */
  lotItems?: LotItem[] | null;
}): Promise<PublicListing> {
  const status = input.status ?? "active";
  const source = input.source ?? "charsi";
  const listingType = input.listingType ?? "fixed";
  const productType = input.productType ?? "card";
  const isNonCard = productType !== "card";
  if (isNonCard && listingType === "auction") {
    throw new Error("Auctions are for cards — a download, key, item, or service sells at a fixed price.");
  }
  if (isNonCard && (!input.title || input.title.trim() === "")) {
    throw new Error("A download, key, item, or service needs a title.");
  }
  // A non-card listing has no card, print, grade, or cert: NULL card_id
  // (migration 022), "" print_slug, kind 'other'. A download, a key,
  // and a service are quantity 1 by construction — one file, one key,
  // one booking; a physical item keeps the seller's quantity.
  const cardId = isNonCard ? null : input.cardId;
  const printSlug = isNonCard ? "" : input.printSlug;
  const kind: ListingKind = isNonCard ? "other" : input.kind;
  const company = isNonCard ? null : input.company;
  const grade = isNonCard ? null : input.grade;
  const wear = isNonCard ? null : input.wear;
  const certNumber = isNonCard ? null : input.certNumber;
  let priceCents = input.priceCents;
  let quantity = isNonCard && productType !== "physical_item" ? 1 : input.quantity;
  let durationDays: number | null = null;
  let startingBidCents: number | null = null;
  if (listingType === "auction") {
    // Backstop validation — the route validates first. A bad starting
    // bid or duration throws rather than writing a broken auction.
    startingBidCents = asPriceCents(input.startingBidCents);
    if (startingBidCents === null) throw new Error("Auctions need a starting bid of at least $0.50.");
    durationDays = asAuctionDurationDays(input.durationDays);
    if (durationDays === null) throw new Error("Auctions need a duration of 1, 3, 5, or 7 days.");
    // price_cents mirrors the starting bid (design Q2) so existing
    // price filters/sorts keep working; it is never an ask for auctions.
    priceCents = startingBidCents;
    // Auctions are quantity 1, always.
    quantity = 1;
  }
  // ends_at: no CASE here, on purpose. The old form was
  // `CASE WHEN $19 IS NULL THEN NULL ELSE now() + ($19 || ' days')::interval END`,
  // and a bare `$19 IS NULL` in the CASE condition leaves Postgres
  // unable to infer the parameter's type (42P08 "could not determine
  // data type of parameter $19") — every createListing call failed,
  // which is what killed all Discord-pull drafts on Dec 25. NULL
  // arithmetic already yields NULL, so a null durationDays lands a
  // null ends_at with no CASE; `$19::int` gives the parser the
  // explicit type the bare parameter never had.
  const row = await dbOne<ListingRow>(
    `INSERT INTO listings
       (seller_id, seller_name, seller_avatar, card_id, print_slug, kind, company, grade, wear, quantity, price_cents, currency, notes, status, photos, cert_number, source, origin_ref, listing_type, ends_at, starting_bid_cents)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'USD', $12, $13, $14, $15, $16, $17, $18, now() + ($19::int * interval '1 day'), $20)
     RETURNING ${LISTING_COLS}`,
    [
      input.sellerId,
      input.sellerName,
      input.sellerAvatar,
      cardId,
      printSlug,
      kind,
      company,
      grade,
      wear,
      quantity,
      priceCents,
      input.notes,
      status,
      input.photos,
      certNumber,
      source,
      input.originRef ?? null,
      listingType,
      durationDays,
      startingBidCents,
    ],
  );
  if (!row) throw new Error("Listing was not created.");
  if (input.sourceGuildId !== undefined || input.sourceMessageId !== undefined) {
    // Best-effort guild link: discord_imports is the link of record, and
    // these columns only exist after migration 011. A failure here must
    // never lose a draft that was just created, so it is swallowed.
    try {
      await dbQuery("UPDATE listings SET source_guild_id = $1, source_message_id = $2 WHERE id = $3", [
        input.sourceGuildId ?? null,
        input.sourceMessageId ?? null,
        row.id,
      ]);
    } catch {
      // No guild filter for this listing until the columns exist.
    }
  }
  if (input.lotItems !== undefined && input.lotItems !== null) {
    // Best-effort lot contents: the column only exists after migration
    // 031, and a pre-034 draft still lands (just without its lot
    // contents — the notes still name every card).
    try {
      await dbQuery("UPDATE listings SET lot_items = $2::jsonb WHERE id = $1", [row.id, JSON.stringify(input.lotItems)]);
    } catch {
      // No lot_items column until migration 034 is applied.
    }
  }
  if (input.origin !== undefined || input.compsSnapshot !== undefined || input.externalStatus !== undefined || input.productType !== undefined || input.title !== undefined || input.productDetails !== undefined) {
    // Slice 8 columns (migration 015): origin, comps_snapshot,
    // external_status. Slice 14 columns (migration 022): product_type,
    // title, product_details. One best-effort UPDATE, same pattern as
    // the guild link above — a pre-migration database swallows it and
    // the listing still exists with the defaults.
    try {
      const sets: string[] = [];
      const params: unknown[] = [row.id];
      if (input.origin !== undefined) {
        params.push(input.origin);
        sets.push(`origin = $${params.length}`);
      }
      if (input.compsSnapshot !== undefined) {
        params.push(input.compsSnapshot ? JSON.stringify(input.compsSnapshot) : null);
        sets.push(`comps_snapshot = $${params.length}::jsonb`);
      }
      if (input.externalStatus !== undefined) {
        params.push(input.externalStatus);
        sets.push(`external_status = $${params.length}, external_checked_at = now()`);
      }
      if (input.productType !== undefined) {
        params.push(input.productType);
        sets.push(`product_type = $${params.length}`);
      }
      if (input.title !== undefined) {
        params.push(input.title);
        sets.push(`title = $${params.length}`);
      }
      if (input.productDetails !== undefined) {
        params.push(input.productDetails ? JSON.stringify(input.productDetails) : null);
        sets.push(`product_details = $${params.length}::jsonb`);
      }
      if (sets.length > 0) await dbQuery(`UPDATE listings SET ${sets.join(", ")} WHERE id = $1`, params);
    } catch {
      // No origin/comps/external/product columns until migrations 015 / 022 are applied.
    }
  }
  const listing = toPublicListing(row);
  if (input.origin !== undefined) listing.origin = input.origin;
  if (input.compsSnapshot !== undefined) listing.compsSnapshot = input.compsSnapshot;
  if (input.productType !== undefined) listing.productType = input.productType;
  if (input.title !== undefined) listing.title = input.title;
  return listing;
}

/**
 * Seller-only update. Returns null when the listing is missing, not theirs,
 * or the change isn't allowed. Status transitions:
 *  draft → active (publish; needs at least one seller-owned photo),
 *  draft → cancelled (discard), active/reserved → cancelled,
 *  active/reserved → sold (seller marks it sold).
 * Auctions (design Q10) extend the table: an active auction with bids
 * cannot be cancelled; a reserved auction cannot be cancelled at all —
 * only sold (seller confirms) or ended (seller clicks "Winner didn't
 * pay"). Sold, cancelled, and ended listings never change.
 * Price changes are allowed while draft, active, or reserved; photo changes
 * while draft, active, or reserved. On an auction a price change is
 * blocked once a bid has landed, and before any bid it updates BOTH
 * price_cents and starting_bid_cents to keep the mirror invariant.
 * Detail edits (wear, kind, company, grade, certNumber) are draft-only:
 * they exist so an imported draft whose condition or grading was read wrong
 * can be fixed on review. A raw copy carries no grading; a graded copy
 * needs a company and a grade, and a cert number must fit the company's
 * shape when one is given.
 */
export async function updateListing(
  id: string,
  sellerId: string,
  patch: {
    priceCents?: number;
    status?: "active" | "cancelled" | "sold" | "ended";
    photos?: string[];
    wear?: string | null;
    kind?: "raw" | "graded";
    company?: string | null;
    grade?: string | null;
    certNumber?: string | null;
    /**
     * The card for an unmatched draft (Dec 24): the seller picks it on
     * review. Draft-only; the id must exist in the catalog. Setting
     * the card resets the print to "normal" — the seller then fixes
     * grading with the draft-only detail edits.
     */
    cardId?: string;
    /**
     * Timestamp-photo attestation (slice 9, spec §15.3). Only read when
     * publishing a Discord draft: the author's checkbox, and which photo
     * is the timestamp photo. Ignored for every other transition.
     */
    attestTimestamp?: boolean;
    timestampPhotoUrl?: string | null;
  },
): Promise<PublicListing | null> {
  const current = await dbOne<ListingRow>(`SELECT ${LISTING_COLS} FROM listings WHERE id = $1 AND seller_id = $2`, [id, sellerId]);
  if (!current) return null;
  const from = current.status as ListingStatus;
  if (from === "sold" || from === "cancelled" || from === "ended") return null;
  const isAuction = current.listingType === "auction";
  const hasBids = current.currentBidCents !== null;
  // Slice 9: publishing a Discord draft needs at least one attached
  // photo and the author's timestamp attestation (see
  // checkDiscordDraftPublish). The gate throws PublishBlockedError with
  // the plain message; the route answers 400 with it. A Discord draft's
  // own post attachments count as photos — the attachment IS the
  // timestamp photo — so this branch replaces the own-photo rule below
  // for source 'discord'. Every other draft keeps the own-photo rule.
  let attestedTimestampPhotoUrl: string | null = null;
  if (patch.status !== undefined) {
    const allowed =
      (from === "draft" && (patch.status === "active" || patch.status === "cancelled")) ||
      (from === "active" && patch.status === "sold") ||
      (from === "active" && patch.status === "cancelled" && !(isAuction && hasBids)) ||
      (from === "reserved" && patch.status === "sold") ||
      (from === "reserved" && patch.status === "cancelled" && !isAuction) ||
      (from === "reserved" && patch.status === "ended" && isAuction);
    if (!allowed) return null;
    if (patch.status === "active" && from === "draft") {
      // An unmatched draft has no card — it cannot go live until the
      // seller picks one on review. A priceless draft CAN publish: it
      // goes live as a Best Offer listing (price stays NULL).
      if (!current.cardId) throw new PublishBlockedError("Pick the card for this draft before publishing — it has no card yet.");
      if (current.source === "discord") {
        const gate = checkDiscordDraftPublish(
          { source: current.source, status: from, photos: (current.photos as string[] | null) ?? [] },
          { status: patch.status, photos: patch.photos, attestTimestamp: patch.attestTimestamp, timestampPhotoUrl: patch.timestampPhotoUrl },
        );
        if (!gate.ok) throw new PublishBlockedError(gate.error);
        attestedTimestampPhotoUrl = gate.timestampPhotoUrl;
      } else {
        const photos = patch.photos ?? (current.photos as string[] | null) ?? [];
        if (!hasOwnPhoto(photos)) return null;
      }
    }
  }
  const editRequested = patch.wear !== undefined || patch.kind !== undefined || patch.company !== undefined || patch.grade !== undefined || patch.certNumber !== undefined;
  if (editRequested && from !== "draft") return null;
  // Picking the card for an unmatched draft (Dec 24) is draft-only
  // too, and it resets the print + grading — the old read (if any)
  // described a card that was never identified.
  const cardRequested = patch.cardId !== undefined;
  if (cardRequested && from !== "draft") return null;
  // A sealed product id is a valid pick too — same catalog id space
  // as cards. A sealed pick resets the print to "sealed", not
  // "normal": its one series is the sealed series.
  const pickedCardId = patch.cardId;
  if (cardRequested && pickedCardId !== undefined && !findSealedProduct(pickedCardId) && !getCatalog().cards.some((entry) => entry.id === pickedCardId)) return null;
  const editSets: { column: string; value: unknown }[] = [];
  if (cardRequested && pickedCardId !== undefined) {
    editSets.push({ column: "card_id", value: pickedCardId });
    editSets.push({ column: "print_slug", value: findSealedProduct(pickedCardId) ? SEALED_PRINT_SLUG : "normal" });
    editSets.push({ column: "kind", value: "raw" });
    editSets.push({ column: "wear", value: null });
    editSets.push({ column: "company", value: null });
    editSets.push({ column: "grade", value: null });
    editSets.push({ column: "cert_number", value: null });
  }
  // A card pick and a detail edit never ride in one request — the pick
  // resets the grading, so applying both would set the same columns
  // twice in one UPDATE.
  if (editRequested && !cardRequested) {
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
    // An auction's price is locked once a bid has landed; before any bid
    // the price and the starting bid move together (mirror invariant).
    if (isAuction && hasBids) return null;
    params.push(patch.priceCents);
    sets.push(`price_cents = $${params.length}`);
    if (isAuction) {
      params.push(patch.priceCents);
      sets.push(`starting_bid_cents = $${params.length}`);
    }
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
  if (!row) return null;
  const listing = toPublicListing(row);
  if (attestedTimestampPhotoUrl) {
    // Slice 9: store the attested photo best-effort — the column only
    // exists after migration 016, and a pre-016 publish still lands
    // (just without the badge). timestamp_verified is never set here:
    // v1 has no automated check, so it stays FALSE.
    try {
      await dbQuery(`UPDATE listings SET timestamp_photo_url = $2 WHERE id = $1`, [row.id, attestedTimestampPhotoUrl]);
    } catch {
      // No timestamp columns until migration 016 is applied.
    }
    listing.timestampPhotoUrl = attestedTimestampPhotoUrl;
    listing.timestampVerified = false;
  }
  return listing;
}

export async function listOffers(listingId: string): Promise<OfferWithTurn[]> {
  const offers = await dbQuery<OfferRow>(`SELECT ${OFFER_COLS} FROM offers WHERE listing_id = $1 ORDER BY created_at DESC`, [listingId]);
  const latest = await latestOfferEvents(offers.map((offer) => offer.id));
  return offers.map((offer) => {
    const event = latest.get(offer.id);
    return {
      ...offer,
      lastEventRole: event ? event.actorRole : null,
      lastEventAt: event ? event.createdAt : null,
      lastEventAmountCents: event ? event.amountCents : null,
    };
  });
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
  return dbTx(async (query) => {
    const rows = await query<OfferRow>(
      `INSERT INTO offers (listing_id, buyer_id, buyer_name, amount_cents, currency, message, status)
       VALUES ($1, $2, $3, $4, 'USD', $5, 'open') RETURNING ${OFFER_COLS}`,
      [input.listingId, input.buyerId, input.buyerName, input.amountCents, input.message],
    );
    const row = rows[0];
    if (!row) throw new Error("Offer was not created.");
    // The original offer is the first step of its history (Dec 25,
    // 2026 — counter-offers). Best-effort: a pre-049 database has no
    // offer_events table, so the offer still lands without history.
    await query(
      `INSERT INTO offer_events (offer_id, actor_id, actor_role, kind, amount_cents, message, created_at)
       VALUES ($1, $2, 'buyer', 'offer', $3, $4, $5)`,
      [row.id, input.buyerId, input.amountCents, input.message, row.createdAt],
    ).catch(() => undefined);
    return row;
  });
}

/**
 * Accept one offer: the offer becomes accepted, every other open offer on
 * the listing is declined, and the listing is reserved for that buyer.
 * Declining only touches the one offer. All of it happens in one
 * transaction, and only when the listing belongs to the seller.
 */
/**
 * Decide an open offer. The listing's seller accepts or declines
 * (any open offer). The offer's buyer can also accept or decline —
 * but only as the ANSWER to a seller counter: the latest history
 * step must be the seller's, so a buyer can never "accept" their
 * own unanswered offer. The decision is recorded in offer_events
 * with the decider's role.
 */
export async function decideOffer(
  listingId: string,
  offerId: string,
  actorId: string,
  decision: "accepted" | "declined",
): Promise<OfferRow | null> {
  return dbTx(async (query) => {
    const listings = await query<ListingRow>("SELECT id, seller_id AS \"sellerId\" FROM listings WHERE id = $1 AND status = 'active'", [listingId]);
    if (listings.length === 0) return null;
    const sellerId = listings[0]?.sellerId;
    const offers = await query<OfferRow>(
      `SELECT ${OFFER_COLS} FROM offers WHERE id = $1 AND listing_id = $2 AND status = 'open'`,
      [offerId, listingId],
    );
    const offer = offers[0];
    if (!offer) return null;
    const role = actorId === sellerId ? "seller" : actorId === offer.buyerId ? "buyer" : null;
    if (!role) return null;
    if (role === "buyer") {
      // A buyer only ever decides a counter the seller sent — the
      // latest step must be the seller's, or this is the buyer
      // answering their own offer, which is not a decision.
      const latest = await query<{ actorRole: string }>(
        `SELECT actor_role AS "actorRole" FROM offer_events WHERE offer_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [offerId],
      ).catch(() => [] as { actorRole: string }[]);
      if (latest[0]?.actorRole !== "seller") return null;
    }
    const updated = await query<OfferRow>(
      `UPDATE offers SET status = $1, updated_at = now() WHERE id = $2 AND listing_id = $3 AND status = 'open' RETURNING ${OFFER_COLS}`,
      [decision, offerId, listingId],
    );
    if (updated.length === 0) return null;
    const decided = updated[0] as OfferRow;
    // The decision is the last step of the history (Dec 25, 2026).
    await query(
      `INSERT INTO offer_events (offer_id, actor_id, actor_role, kind, amount_cents, message) VALUES ($1, $2, $3, $4, $5, '')`,
      [offerId, actorId, role, decision, decided.amountCents],
    ).catch(() => undefined);
    if (decision === "accepted") {
      // The other open offers are declined too — each one gets its
      // own history step, so their buyers see why, not just "declined".
      const declined = await query<{ id: string; buyerId: string; amountCents: number }>(
        `UPDATE offers SET status = 'declined', updated_at = now() WHERE listing_id = $1 AND status = 'open' AND id <> $2 RETURNING id, buyer_id AS "buyerId", amount_cents AS "amountCents"`,
        [listingId, offerId],
      );
      for (const other of declined) {
        await query(
          `INSERT INTO offer_events (offer_id, actor_id, actor_role, kind, amount_cents, message) VALUES ($1, $2, 'seller', 'declined', $3, '')`,
          [other.id, sellerId, other.amountCents],
        ).catch(() => undefined);
      }
      // The listing reserves for the accepted offer's buyer — reserved_by
      // is what checkout checks before letting them pay. No expiry here:
      // the reservation only gains a window once they start checkout.
      await query("UPDATE listings SET status = 'reserved', reserved_by = $2, updated_at = now() WHERE id = $1", [listingId, decided.buyerId]);
    }
    return updated[0] as OfferRow;
  });
}

/**
 * Convert a fixed-price listing to an auction (Dec 25, 2026 — Dan).
 * Every listing starts fixed / Best Offer; converting is just a type
 * change — the previous price does not carry over, the seller sets a
 * fresh starting bid + duration, and ends_at is computed server-side.
 * Open offers are voided (declined + a history step each), not
 * blockers: an auction has no accept-offer path, so an open offer
 * would dangle — a buyer thinking their offer is live on a listing
 * that can never accept it — and blocking conversion would punish
 * the seller for having interest. Returns null when the listing is
 * missing, not theirs, or not a fixed active card listing; a second
 * convert is a no-op null, never a double flip. The caller notifies
 * the voided buyers. The product-type check reads through
 * getProductInfo (best-effort, pre-022 databases have no column and
 * only ever held cards) instead of the UPDATE guard, and the type
 * never changes after creation, so the check cannot race.
 */
export async function convertListingToAuction(
  listingId: string,
  sellerId: string,
  startingBidCents: number,
  durationDays: number,
): Promise<{ listing: PublicListing; voidedOffers: { id: string; buyerId: string; amountCents: number }[] } | null> {
  const info = await getProductInfo(listingId);
  if (info && info.productType !== "card") return null;
  const voidedOffers = await dbTx(async (query) => {
    const rows = await query<ListingRow>(`SELECT ${LISTING_COLS} FROM listings WHERE id = $1 FOR UPDATE`, [listingId]);
    const row = rows[0];
    if (!row) return null;
    if (row.sellerId !== sellerId) return null;
    if (row.listingType !== "fixed" || row.status !== "active") return null;
    const endsAt = auctionEndsAt(durationDays);
    const updated = await query<ListingRow>(
      `UPDATE listings SET listing_type = 'auction', ends_at = $2, starting_bid_cents = $3, price_cents = $3, quantity = 1,
         current_bid_cents = NULL, current_bidder_id = NULL, current_bidder_name = NULL, updated_at = now()
       WHERE id = $1 AND seller_id = $4 AND listing_type = 'fixed' AND status = 'active'
       RETURNING ${LISTING_COLS}`,
      [listingId, endsAt.toISOString(), startingBidCents, sellerId],
    );
    if (updated.length === 0) return null;
    // The other open offers are declined too — each one gets its own
    // history step, so their buyers see why, not just "declined".
    const voided = await query<{ id: string; buyerId: string; amountCents: number }>(
      `UPDATE offers SET status = 'declined', updated_at = now() WHERE listing_id = $1 AND status = 'open' RETURNING id, buyer_id AS "buyerId", amount_cents AS "amountCents"`,
      [listingId],
    );
    for (const other of voided) {
      await query(
        `INSERT INTO offer_events (offer_id, actor_id, actor_role, kind, amount_cents, message) VALUES ($1, $2, 'seller', 'declined', $3, '')`,
        [other.id, sellerId, other.amountCents],
      ).catch(() => undefined);
    }
    return voided;
  });
  if (voidedOffers === null) return null;
  const listing = await getListing(listingId);
  if (!listing) return null;
  return { listing, voidedOffers };
}

export async function withdrawOffer(listingId: string, offerId: string, buyerId: string): Promise<OfferRow | null> {
  return dbTx(async (query) => {
    const rows = await query<OfferRow>(
      `UPDATE offers SET status = 'withdrawn', updated_at = now() WHERE id = $1 AND listing_id = $2 AND buyer_id = $3 AND status = 'open' RETURNING ${OFFER_COLS}`,
      [offerId, listingId, buyerId],
    );
    const row = rows[0];
    if (!row) return null;
    await query(
      `INSERT INTO offer_events (offer_id, actor_id, actor_role, kind, amount_cents, message) VALUES ($1, $2, 'buyer', 'withdrawn', $3, '')`,
      [offerId, buyerId, row.amountCents],
    ).catch(() => undefined);
    return row;
  });
}

/**
 * Counter an open offer (Dec 25, 2026 — Dan). The seller counters
 * the buyer's offer, or the buyer counters the seller's counter back:
 * the amount on the offer becomes the new amount (status stays
 * 'open'), the step is recorded in offer_events, and the caller
 * notifies the other side (offer_countered, deduped on the event
 * row). Returns null when the offer is not open, or the actor is
 * neither the listing's seller nor the offer's buyer — a buyer can
 * never counter someone else's offer, and a seller can never counter
 * on a listing that is not theirs.
 */
export async function counterOffer(
  listingId: string,
  offerId: string,
  actorId: string,
  amountCents: number,
  message: string,
): Promise<{ offer: OfferRow; event: OfferEventRow } | null> {
  return dbTx(async (query) => {
    const listings = await query<{ sellerId: string }>(`SELECT seller_id AS "sellerId" FROM listings WHERE id = $1 AND status = 'active'`, [listingId]);
    if (listings.length === 0) return null;
    const sellerId = listings[0]?.sellerId;
    const offers = await query<OfferRow>(
      `SELECT ${OFFER_COLS} FROM offers WHERE id = $1 AND listing_id = $2 AND status = 'open'`,
      [offerId, listingId],
    );
    const offer = offers[0];
    if (!offer) return null;
    const role = actorId === sellerId ? "seller" : actorId === offer.buyerId ? "buyer" : null;
    if (!role) return null;
    const updated = await query<OfferRow>(
      `UPDATE offers SET amount_cents = $1, updated_at = now() WHERE id = $2 AND listing_id = $3 AND status = 'open' RETURNING ${OFFER_COLS}`,
      [amountCents, offerId, listingId],
    );
    const next = updated[0];
    if (!next) return null;
    const events = await query<OfferEventRow>(
      `INSERT INTO offer_events (offer_id, actor_id, actor_role, kind, amount_cents, message) VALUES ($1, $2, $3, 'counter', $4, $5) RETURNING ${OFFER_EVENT_COLS}`,
      [offerId, actorId, role, amountCents, message],
    );
    const event = events[0];
    if (!event) throw new Error("Counter was not recorded.");
    return { offer: next, event };
  });
}

/** Every step of one offer's history, oldest first. Empty before migration 049. */
export async function listOfferEvents(offerId: string): Promise<OfferEventRow[]> {
  try {
    return await dbQuery<OfferEventRow>(`SELECT ${OFFER_EVENT_COLS} FROM offer_events WHERE offer_id = $1 ORDER BY created_at ASC`, [offerId]);
  } catch {
    return [];
  }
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
