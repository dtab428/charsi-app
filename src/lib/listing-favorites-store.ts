import { dbOne, dbQuery, isDbNotSetupError } from "./db";
import type { RecentListing } from "./favorites-store";
import type { PublicListing } from "./marketplace";
import { emitNotification, enrichListingIdentity, type NotificationType } from "./notifications";

/**
 * Server-only data access for Charsi listing favorites (Dec 26,
 * 2026 — wishlist category 3). The wishlist before this was
 * card-level only: a card + print + grade that alerts when a NEW
 * listing of that card appears. A listing favorite is the opposite
 * direction — one exact listing on Charsi the user already found,
 * watched for its own price changes, sale, and removal. Wild
 * listing watches (eBay etc.) live in their own store
 * (ebay-listing-watch.ts); this store is Charsi listings only.
 *
 * Storage is the listing_favorites table (migration 057):
 * (user_id, listing_id), one row per favorite. The toggle is
 * idempotent by construction — INSERT ... ON CONFLICT DO NOTHING
 * and a DELETE that matches nothing both leave exactly the state
 * asked for, so favoriting twice is still one favorite.
 *
 * Reads degrade like the rest of the favorites code: a pre-057
 * database (42P01) reads every listing as not favorited and every
 * list as empty, so the site keeps working until the migration is
 * applied. The toggle write is the one place that must fail loudly
 * instead — it throws so the route answers 503.
 */

export type ListingFavoriteEvent = "price_changed" | "sold" | "removed";

export type ListingFavorite = {
  listingId: string;
  createdAt: string;
  /** The listing's current status — active, sold, cancelled, ended — so the Watching view can show a sold favorite as sold instead of dropping it. */
  status: string;
  /** Rich title (set + number + print + grade), resolved once here so the Watching view never re-derives it. */
  title: string;
  cardId: string;
  printSlug: string;
  /** Null for a priceless (Best Offer) listing. */
  priceCents: number | null;
  sellerName: string;
  sellerId: string;
  thumbnailUrl: string | null;
};

export type ListingFavoriteAlert = {
  type: NotificationType;
  title: string;
  body: string;
  link: string;
  thumbnailUrl: string | null;
  refType: string;
  refId: string;
};

/** A listing id from request input: a UUID, or "" for anything else. */
export function asListingFavoriteId(value: unknown): string {
  if (typeof value !== "string") return "";
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim()) ? value.trim() : "";
}

/** Whether this user has favorited this listing. False when the table is not there yet (migration 057). */
export async function isListingFavorited(userId: string, listingId: string): Promise<boolean> {
  try {
    const row = await dbOne<{ exists: boolean }>("SELECT EXISTS (SELECT 1 FROM listing_favorites WHERE user_id = $1 AND listing_id = $2::uuid) AS exists", [
      userId,
      listingId,
    ]);
    return row?.exists === true;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

/**
 * Set the favorite state. Idempotent — favoriting twice keeps one
 * row, unfavoriting twice keeps none. Returns the state after the
 * write. Throws when the table is not there yet (migration 057),
 * so the route answers 503 instead of pretending it saved.
 */
export async function setListingFavorite(userId: string, listingId: string, favorited: boolean): Promise<boolean> {
  if (favorited) {
    await dbQuery("INSERT INTO listing_favorites (user_id, listing_id) VALUES ($1, $2::uuid) ON CONFLICT DO NOTHING", [userId, listingId]);
    return true;
  }
  await dbQuery("DELETE FROM listing_favorites WHERE user_id = $1 AND listing_id = $2::uuid", [userId, listingId]);
  return false;
}

/** The user ids watching one listing, for the alert fan-out. Empty when the table is not there yet. */
export async function listListingFavoriterIds(listingId: string): Promise<string[]> {
  try {
    const rows = await dbQuery<{ userId: string }>("SELECT user_id AS \"userId\" FROM listing_favorites WHERE listing_id = $1::uuid", [listingId]);
    return rows.map((row) => row.userId);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/**
 * The user's favorited Charsi listings, newest first, with the
 * listing snapshot the Watching view renders. Sold and cancelled
 * favorites stay in the list with their status — the user sees the
 * outcome and unfavorites when done, instead of the row vanishing
 * silently. Empty when the table is not there yet.
 */
export async function listListingFavorites(userId: string): Promise<ListingFavorite[]> {
  let rows: {
    listingId: string;
    createdAt: string;
    status: string;
    title: string | null;
    cardId: string;
    printSlug: string;
    priceCents: number | null;
    sellerName: string;
    sellerId: string;
    company: string | null;
    grade: string | null;
  }[];
  try {
    rows = await dbQuery(
      `SELECT f.listing_id AS "listingId",
              to_char(f.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
              l.status, l.title, l.card_id AS "cardId", l.print_slug AS "printSlug",
              l.price_cents AS "priceCents", l.seller_name AS "sellerName", l.seller_id AS "sellerId",
              l.company, l.grade
         FROM listing_favorites f
         JOIN listings l ON l.id = f.listing_id
        WHERE f.user_id = $1
        ORDER BY f.created_at DESC`,
      [userId],
    );
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
  const favorites: ListingFavorite[] = [];
  for (const row of rows) {
    // enrichListingIdentity resolves the catalog title + the
    // listing's own photo (catalog art behind it) — the same rich
    // identity the new-listing alerts use, so a favorite reads the
    // same as the alert that named it. The stored title is the
    // fallback for non-card listings, which have no catalog card.
    const { title, thumbnailUrl } = await enrichListingIdentity({
      id: row.listingId,
      cardId: row.cardId,
      cardName: row.title ?? row.cardId,
      printSlug: row.printSlug,
      priceCents: row.priceCents,
      sellerName: row.sellerName,
      sellerId: row.sellerId,
      createdAt: row.createdAt,
      company: row.company,
      grade: row.grade,
    }).catch(() => ({ title: row.title ?? row.cardId, thumbnailUrl: null }));
    favorites.push({
      listingId: row.listingId,
      createdAt: row.createdAt,
      status: row.status,
      title,
      cardId: row.cardId,
      printSlug: row.printSlug,
      priceCents: row.priceCents,
      sellerName: row.sellerName,
      sellerId: row.sellerId,
      thumbnailUrl,
    });
  }
  return favorites;
}

/** A PublicListing as the RecentListing the alert helpers take, with the display card name. */
export function recentListingFromPublic(listing: PublicListing): RecentListing & { cardName: string } {
  return {
    id: listing.id,
    cardId: listing.cardId,
    cardName: listing.card?.name ?? listing.title ?? listing.cardId,
    printSlug: listing.printSlug,
    priceCents: listing.priceCents,
    sellerName: listing.sellerName,
    sellerId: listing.sellerId,
    createdAt: listing.createdAt,
    company: listing.company ?? null,
    grade: listing.grade ?? null,
  };
}

function dollars(cents: number | null | undefined): string {
  if (cents == null) return "";
  return `$${(cents / 100).toFixed(2)}`;
}

/**
 * Pure: one listing-favorite alert — title, body, link, and the
 * dedupe key — for one event on one listing. The dedupe key is
 * (user, type, ref): a price change dedupes per new price, so
 * $100 → $90 → $100 → $90 pings three times, not four (the second
 * $90 is the same key as the first); sold and removed each fire
 * once per listing, ever. A priceless listing says "price not
 * shown" instead of $0 — never render a null price as $0.
 */
export function buildListingFavoriteAlert(input: {
  listing: RecentListing & { cardName: string };
  event: ListingFavoriteEvent;
  /** The price before this change — shown for a price change, ignored otherwise. */
  oldPriceCents?: number | null;
  /** Rich title (set + number + print + grade), from enrichListingIdentity. */
  title: string;
  thumbnailUrl: string | null;
}): ListingFavoriteAlert {
  const { listing, event, title } = input;
  const link = `/listings/${listing.id}`;
  if (event === "price_changed") {
    const now = dollars(listing.priceCents);
    const was = input.oldPriceCents != null ? dollars(input.oldPriceCents) : "";
    return {
      type: "listing_price_changed",
      title: `Price changed on a listing you favorited: ${title}`,
      body:
        listing.priceCents != null && was
          ? `${title} — now ${now} (was ${was}).`
          : listing.priceCents != null
            ? `${title} — now ${now}.`
            : `${title} — price not shown.`,
      link,
      thumbnailUrl: input.thumbnailUrl,
      refType: "listing_favorite",
      refId: `${listing.id}:price:${listing.priceCents ?? "none"}`,
    };
  }
  if (event === "sold") {
    return {
      type: "listing_sold",
      title: `A listing you favorited just sold: ${title}`,
      body: listing.priceCents != null ? `${title} — sold for ${dollars(listing.priceCents)}.` : `${title} — sold.`,
      link,
      thumbnailUrl: input.thumbnailUrl,
      refType: "listing_favorite",
      refId: `${listing.id}:sold`,
    };
  }
  return {
    type: "listing_removed",
    title: `A listing you favorited was removed: ${title}`,
    body: `${title} — the seller removed it, so it is no longer available on Charsi.`,
    link,
    thumbnailUrl: input.thumbnailUrl,
    refType: "listing_favorite",
    refId: `${listing.id}:removed`,
  };
}

/**
 * The listing-favorite hook: one event on one listing — tell every
 * user who favorited it, right now, through the one notification
 * system (header bell + Discord DM, email opt-in). The seller is
 * never notified of their own listing (they cannot favorite it,
 * but a stale row must not ping them either). Best-effort — never
 * throws: a missing table reads as no favoriters, and a failed
 * emit is the notification system's problem, logged there.
 */
export async function notifyListingFavoriters(
  listing: RecentListing & { cardName: string },
  event: ListingFavoriteEvent,
  origin = "https://charsi-app.vercel.app",
  oldPriceCents?: number | null,
): Promise<{ notified: number; notSetup: boolean }> {
  const result = { notified: 0, notSetup: false };
  try {
    const { title, thumbnailUrl } = await enrichListingIdentity(listing);
    const alert = buildListingFavoriteAlert({ listing, event, oldPriceCents, title, thumbnailUrl });
    const favoriterIds = await listListingFavoriterIds(listing.id);
    for (const userId of favoriterIds) {
      if (userId === listing.sellerId) continue;
      try {
        const emitted = await emitNotification({ userId, ...alert }, origin);
        if (emitted.created) result.notified += 1;
        else if (emitted.notSetup) result.notSetup = true;
      } catch {
        // One bad favoriter never stops the rest.
      }
    }
  } catch (error) {
    if (isDbNotSetupError(error)) return { notified: 0, notSetup: true };
    // Anything else (catalog missing, photo read failed) is also
    // best-effort — the listing change already landed.
  }
  return result;
}
