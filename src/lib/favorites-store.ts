import { dbOne, dbQuery } from "./db";
import { listCollection, type CollectionEntry } from "./collection-store";
import { asPrintSlug } from "./marketplace";

/**
 * Server-only data access for favorites notifications (slice 2). Routes,
 * server components and the cron job call these; nothing here is imported
 * by client code.
 *
 * Favorites are wishlist entries (bucket "wishlists" in Redis/local
 * files). A favorite is one card plus an optional printing slug — the same
 * slug listings store in print_slug, so a favorite with a printing matches
 * only that print, and a favorite without one (printSlug '') matches every
 * print of the card. "New" state lives in Postgres (favorite_last_seen):
 * a listing created after a favorite's last_seen_at counts as new, and a
 * favorite with no last_seen row treats everything currently listed as
 * new — everything is new until you first view it.
 *
 * Every function throws DatabaseUnavailableError when DATABASE_URL is not
 * set — the caller turns that into a 503 with setup instructions.
 */

export type Favorite = {
  cardId: string;
  /** '' when the favorite has no specific printing. */
  printSlug: string;
};

export type FavoriteCount = Favorite & { newCount: number };

export type AlertSettings = {
  email: string;
  enabled: boolean;
};

export type RecentListing = {
  id: string;
  cardId: string;
  printSlug: string;
  priceCents: number;
  sellerName: string;
  createdAt: string;
};

export type MatchedFavorite = Favorite & { listings: RecentListing[] };

/** Cap how many favorites one counts/alerts pass considers, so a huge wishlist stays bounded. */
export const MAX_FAVORITES_PER_RUN = 500;

/** One favorite per wishlist entry, deduplicated by card + print. */
export function favoritesFromEntries(entries: CollectionEntry[]): Favorite[] {
  const seen = new Set<string>();
  const out: Favorite[] = [];
  for (const entry of entries) {
    const favorite: Favorite = { cardId: entry.cardId, printSlug: entry.printing ?? "" };
    const key = `${favorite.cardId}::${favorite.printSlug}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(favorite);
  }
  return out;
}

/**
 * An alert email address, trimmed and lowercased, or null when the value
 * is not a plausible email. Caps length at 254 characters (RFC 5321).
 */
export function validateAlertEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length < 3 || email.length > 254) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return null;
  if (email.includes("..")) return null;
  return email;
}

/** Per-favorite new-listing counts for one user, from their wishlist. */
export async function getNewCounts(userId: string): Promise<FavoriteCount[]> {
  const favorites = favoritesFromEntries(await listCollection(userId, "wishlists")).slice(0, MAX_FAVORITES_PER_RUN);
  if (favorites.length === 0) return [];
  const params: unknown[] = [userId];
  const values = favorites
    .map((favorite) => {
      params.push(favorite.cardId, favorite.printSlug);
      return `($${params.length - 1}::text, $${params.length}::text)`;
    })
    .join(", ");
  const rows = await dbQuery<FavoriteCount>(
    `SELECT w.card_id AS "cardId", w.print_slug AS "printSlug", COUNT(l.id)::int AS "newCount"
       FROM (VALUES ${values}) AS w(card_id, print_slug)
       LEFT JOIN favorite_last_seen s
         ON s.user_id = $1 AND s.card_id = w.card_id AND s.print_slug = w.print_slug
       LEFT JOIN listings l
         ON l.card_id = w.card_id
        AND (w.print_slug = '' OR l.print_slug = w.print_slug)
        AND l.status = 'active'
        AND (s.last_seen_at IS NULL OR l.created_at > s.last_seen_at)
      GROUP BY w.card_id, w.print_slug`,
    params,
  );
  return rows;
}

/**
 * Record that a user has viewed their favorites: one favorite (cardId +
 * printSlug, '' when the favorite has no specific printing), or every
 * favorite when cardId is omitted.
 */
export async function markSeen(userId: string, cardId?: string, printSlug?: string): Promise<void> {
  const favorites: Favorite[] =
    cardId === undefined
      ? favoritesFromEntries(await listCollection(userId, "wishlists")).slice(0, MAX_FAVORITES_PER_RUN)
      : [{ cardId, printSlug: printSlug ?? "" }];
  if (favorites.length === 0) return;
  const params: unknown[] = [userId];
  const values = favorites
    .map((favorite) => {
      params.push(favorite.cardId, favorite.printSlug);
      return `($1, $${params.length - 1}::text, $${params.length}::text, now())`;
    })
    .join(", ");
  await dbQuery(
    `INSERT INTO favorite_last_seen (user_id, card_id, print_slug, last_seen_at)
     VALUES ${values}
     ON CONFLICT (user_id, card_id, print_slug) DO UPDATE SET last_seen_at = now()`,
    params,
  );
}

export async function getAlertSettings(userId: string): Promise<AlertSettings | null> {
  return dbOne<AlertSettings>("SELECT email, enabled FROM user_alerts WHERE user_id = $1", [userId]);
}

export async function upsertAlertSettings(userId: string, email: string, enabled: boolean): Promise<AlertSettings> {
  const row = await dbOne<AlertSettings>(
    `INSERT INTO user_alerts (user_id, email, enabled)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO UPDATE SET email = EXCLUDED.email, enabled = EXCLUDED.enabled, updated_at = now()
     RETURNING email, enabled`,
    [userId, email, enabled],
  );
  if (!row) throw new Error("Alert settings were not saved.");
  return row;
}

/** Returns null when the user has no alert email saved yet. */
export async function setAlertsEnabled(userId: string, enabled: boolean): Promise<AlertSettings | null> {
  return dbOne<AlertSettings>(
    "UPDATE user_alerts SET enabled = $2, updated_at = now() WHERE user_id = $1 RETURNING email, enabled",
    [userId, enabled],
  );
}

/** Users who opted in to alert emails, oldest-updated first. Capped so one cron run stays bounded. */
export async function listEnabledAlertUsers(limit = 50): Promise<{ userId: string; email: string }[]> {
  return dbQuery<{ userId: string; email: string }>(
    `SELECT user_id AS "userId", email FROM user_alerts WHERE enabled = true ORDER BY updated_at ASC LIMIT $1`,
    [Math.max(1, Math.min(50, limit))],
  );
}

/** Active listings for these cards created at or after `since`, newest first. Capped so one cron run stays bounded. */
export async function listRecentActiveListings(cardIds: string[], since: Date, limit = 200): Promise<RecentListing[]> {
  if (cardIds.length === 0) return [];
  return dbQuery<RecentListing>(
    `SELECT id, card_id AS "cardId", print_slug AS "printSlug", price_cents AS "priceCents",
            seller_name AS "sellerName",
            to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
       FROM listings
      WHERE status = 'active' AND card_id = ANY($1) AND created_at >= $2
      ORDER BY created_at DESC LIMIT $3`,
    [cardIds, since.toISOString(), Math.max(1, Math.min(200, limit))],
  );
}

/** The listing ids this user has already been emailed about, out of the given ids. */
export async function getSentListingIds(userId: string, listingIds: string[]): Promise<Set<string>> {
  if (listingIds.length === 0) return new Set();
  const rows = await dbQuery<{ listing_id: string }>("SELECT listing_id FROM listing_alerts WHERE user_id = $1 AND listing_id = ANY($2)", [
    userId,
    listingIds,
  ]);
  return new Set(rows.map((row) => row.listing_id));
}

/** Record that a user has been emailed about these listings. Already-recorded rows are left alone. */
export async function recordSentAlerts(userId: string, listingIds: string[]): Promise<void> {
  if (listingIds.length === 0) return;
  const params: unknown[] = [userId];
  const values = listingIds
    .map((listingId) => {
      params.push(listingId);
      return `($1, $${params.length}::uuid)`;
    })
    .join(", ");
  await dbQuery(`INSERT INTO listing_alerts (user_id, listing_id) VALUES ${values} ON CONFLICT DO NOTHING`, params);
}

/**
 * Pure grouping for the cron job: match recent listings against a user's
 * favorites, keeping only listings created at or after `since` that the
 * user has not already been emailed about (`sentIds`). A favorite with
 * printSlug '' matches every print of its card. Favorites with no match
 * are left out.
 */
export function matchNewListings(favorites: Favorite[], listings: RecentListing[], sentIds: Set<string>, since: Date): MatchedFavorite[] {
  const sinceMs = since.getTime();
  const matched: MatchedFavorite[] = [];
  for (const favorite of favorites) {
    const fresh = listings.filter(
      (listing) =>
        listing.cardId === favorite.cardId &&
        (favorite.printSlug === "" || listing.printSlug === favorite.printSlug) &&
        !sentIds.has(listing.id) &&
        Date.parse(listing.createdAt) >= sinceMs,
    );
    if (fresh.length > 0) matched.push({ ...favorite, listings: fresh });
  }
  return matched;
}

/** A print slug from request input: a valid slug, or '' for none/invalid. */
export function asFavoritePrintSlug(value: unknown): string {
  return asPrintSlug(value) ?? "";
}
