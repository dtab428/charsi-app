import { toPublic, type IndexedCatalog } from "./catalog";
import { dbQuery } from "./db";
import { isFreshEbayListing, searchEbayNew, searchEbayNewForSealed } from "./ebay";
import type { AlertListing } from "./email";
import type { Favorite } from "./favorites-store";
import { printLabel } from "./prints";
import { findSealedProduct } from "./sealed";
import type { Listing } from "./types";

/**
 * Server-only eBay new-listing alerts (feature 1). The favorites-alerts
 * cron runs an eBay pass inside its per-user loop: for each user's
 * favorited cards it searches eBay for listings created in the last
 * 25 hours and folds the matches into the same summary as the Charsi
 * listings. eBay alerts are email-only — they never touch
 * favorite_last_seen, so the wishlist blue dot stays Charsi-only — and
 * dedupe lives in ebay_listing_alerts, not listing_alerts (whose
 * listing_id is a UUID foreign key to listings and cannot hold eBay
 * item IDs). See db/migrations/006_ebay_alerts.sql.
 *
 * Cadence (Dan, Dec 24 ~11:49pm + Dec 25 ~00:08am): the cron runs
 * every 15 minutes — eBay has no push feed, so 15-minute polling in
 * small batches is the fast lane, and the run backs off on walls
 * (a failed Browse call just skips that favorite this run). Never
 * claim instant eBay detection.
 *
 * Every function throws DatabaseUnavailableError when DATABASE_URL is
 * not set — the cron route turns that into a 503 with setup
 * instructions. Until migration 006 is applied the tables do not
 * exist; the cron route guards the eBay pass so a missing table skips
 * eBay for that run instead of failing the Charsi alerts.
 */

/**
 * How many eBay checks the pass runs per cron run, across all users.
 * Slice 22 raised this to 20: at the 15-minute cadence that is at
 * most 1,920 Browse calls/day if every run is full — the budget guard
 * for the eBay app quota (unverified for this app; lower it if eBay
 * walls us). The delivery step searches every grade of a selected
 * (card, print) key, so one key can cost several Browse calls.
 */
export const EBAY_ALERT_MAX_FAVORITES_PER_RUN = 20;
/**
 * How many of one user's eBay checks run per cron run. 10 covers
 * Dan's eight scanner cards (nine (card, print) keys) in a single
 * run; with more alert users the total cap binds first and watches
 * rotate. Lower this if more users join and one user starves the rest.
 */
export const EBAY_ALERT_MAX_PER_USER = 10;
/** The freshness window, in hours — the same ~25h the Charsi pass uses. */
export const EBAY_ALERT_FRESHNESS_HOURS = 25;

export type EbayFavoriteCheck = {
  userId: string;
  cardId: string;
  printSlug: string;
  /** ISO timestamp of the last eBay search, or null when never checked. */
  lastCheckedAt: string | null;
};

export type EbaySentRow = {
  ebayItemId: string;
  cardId: string;
  printSlug: string;
};

export type EbayCandidate = {
  favorite: Favorite;
  listing: Listing;
};

export type EbayScanResult = {
  alertListings: AlertListing[];
  sentRows: EbaySentRow[];
  /** Favorites actually searched this run (including ones eBay failed on). */
  checked: number;
};

/**
 * Pure: which favorites this run should search. Never-checked favorites
 * come first, then stalest first; capped at maxTotal overall and
 * maxPerUser per user, so a huge wishlist rotates through over runs
 * instead of burning a Browse call per favorite per run. Ties keep
 * first-seen order (Array sort is stable).
 */
export function selectEbayChecks(candidates: EbayFavoriteCheck[], maxTotal: number, maxPerUser: number): EbayFavoriteCheck[] {
  const total = Math.max(0, Math.floor(maxTotal) || 0);
  const perUser = Math.max(0, Math.floor(maxPerUser) || 0);
  const ordered = [...candidates].sort((a, b) => {
    const timeA = a.lastCheckedAt ? Date.parse(a.lastCheckedAt) : 0;
    const timeB = b.lastCheckedAt ? Date.parse(b.lastCheckedAt) : 0;
    return timeA - timeB;
  });
  const picked: EbayFavoriteCheck[] = [];
  const perUserCount = new Map<string, number>();
  for (const candidate of ordered) {
    if (picked.length >= total) break;
    const count = perUserCount.get(candidate.userId) ?? 0;
    if (count >= perUser) continue;
    perUserCount.set(candidate.userId, count + 1);
    picked.push(candidate);
  }
  return picked;
}

/**
 * Pure: collapse the candidate pool to one entry per eBay check key
 * (user :: card :: print). A favorite and a saved search on the same
 * card + print + grade are the same Browse query, and two grades of
 * one card share the check-time record anyway — without this, Dan's
 * 19 favorites + 19 searches would fill the per-user cap with
 * duplicates and half his watches would never be selected. First
 * occurrence wins; same-key candidates carry the same lastCheckedAt,
 * so the choice is arbitrary.
 */
export function dedupeEbayChecks(candidates: EbayFavoriteCheck[]): EbayFavoriteCheck[] {
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const key = `${candidate.userId}::${candidate.cardId}::${candidate.printSlug}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Pure: keep only candidates that count as new for this user — a real
 * eBay item id, created inside `since`, not already emailed to this
 * user, not already seen once in this run (two favorites of one user
 * can match the same listing), and at or under the favorite's max
 * price when it has one (slice 5). A grade-scoped favorite's rows
 * were already filtered by grade in the search itself.
 */
export function filterNewEbayListings(candidates: EbayCandidate[], sentIds: Set<string>, since: Date): EbayCandidate[] {
  const seen = new Set<string>();
  return candidates.filter(({ favorite, listing }) => {
    if (!listing.itemId || seen.has(listing.itemId) || sentIds.has(listing.itemId)) return false;
    if (!isFreshEbayListing(listing, since)) return false;
    if (favorite.maxPriceCents != null && (listing.price == null || Math.round(listing.price * 100) > favorite.maxPriceCents)) return false;
    seen.add(listing.itemId);
    return true;
  });
}

/**
 * One eBay row as an alert-email line. eBay prices are dollars; the email wants cents.
 * `extra` (Dec 25, ~01:28am) carries the rich identity — set, set number,
 * grade, thumbnail — from the catalog card + the eBay image, so four
 * listings of one card stop reading as four identical "Rayquaza — $price"
 * lines. Omitted extra keeps the old four-field shape.
 */
export function toAlertListing(
  listing: Listing,
  cardName: string,
  printLabelText: string,
  extra?: { setName?: string; setNumber?: string; gradeLabel?: string; thumbnailUrl?: string | null; unresolved?: boolean; listingTitle?: string },
): AlertListing {
  return {
    cardName,
    printLabel: printLabelText,
    priceCents: listing.price == null ? 0 : Math.round(listing.price * 100),
    url: listing.url,
    ...(extra?.setName ? { setName: extra.setName } : {}),
    ...(extra?.setNumber ? { setNumber: extra.setNumber } : {}),
    ...(extra?.gradeLabel ? { gradeLabel: extra.gradeLabel } : {}),
    ...(extra?.thumbnailUrl ? { thumbnailUrl: extra.thumbnailUrl } : {}),
    ...(extra?.unresolved ? { unresolved: true } : {}),
    ...(extra?.listingTitle ? { listingTitle: extra.listingTitle } : {}),
  };
}

/** Last eBay check time per favorite for these users, keyed "userId::cardId::printSlug". Favorites never checked are absent. */
export async function getEbayCheckTimes(userIds: string[]): Promise<Map<string, string | null>> {
  if (userIds.length === 0) return new Map();
  const rows = await dbQuery<EbayFavoriteCheck>(
    `SELECT user_id AS "userId", card_id AS "cardId", print_slug AS "printSlug",
            to_char(last_checked_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "lastCheckedAt"
       FROM ebay_favorite_checks WHERE user_id = ANY($1)`,
    [userIds],
  );
  return new Map(rows.map((row) => [`${row.userId}::${row.cardId}::${row.printSlug}`, row.lastCheckedAt]));
}

/** Record that a favorite was just searched on eBay. Only call after a search actually ran. */
export async function recordEbayCheck(userId: string, cardId: string, printSlug: string): Promise<void> {
  await dbQuery(
    `INSERT INTO ebay_favorite_checks (user_id, card_id, print_slug, last_checked_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (user_id, card_id, print_slug) DO UPDATE SET last_checked_at = now()`,
    [userId, cardId, printSlug],
  );
}

/** The eBay item ids this user has already been emailed about, out of the given ids. */
export async function getSentEbayItemIds(userId: string, itemIds: string[]): Promise<Set<string>> {
  if (itemIds.length === 0) return new Set();
  const rows = await dbQuery<{ ebay_item_id: string }>(
    "SELECT ebay_item_id FROM ebay_listing_alerts WHERE user_id = $1 AND ebay_item_id = ANY($2)",
    [userId, itemIds],
  );
  return new Set(rows.map((row) => row.ebay_item_id));
}

/** Record that a user has been emailed about these eBay items. Already-recorded rows are left alone. */
export async function recordSentEbayAlerts(userId: string, rows: EbaySentRow[]): Promise<void> {
  if (rows.length === 0) return;
  const params: unknown[] = [userId];
  const values = rows
    .map((row) => {
      params.push(row.ebayItemId, row.cardId, row.printSlug);
      return `($1, $${params.length - 2}::text, $${params.length - 1}::text, $${params.length}::text)`;
    })
    .join(", ");
  await dbQuery(`INSERT INTO ebay_listing_alerts (user_id, ebay_item_id, card_id, print_slug) VALUES ${values} ON CONFLICT DO NOTHING`, params);
}

/**
 * Search eBay for new listings for one user's favorites and build the
 * alert-email lines. One Browse call per favorite; a favorite whose
 * search fails is left unchecked for the next run, and a favorite with
 * no catalog card is skipped. A failed search never throws — the caller
 * still sends whatever the Charsi pass found. A grade-scoped favorite
 * (slice 5) searches with its grade, so its rows are already filtered;
 * a max-price favorite drops rows over its cap in filterNewEbayListings.
 */
export async function findNewEbayListings(
  userId: string,
  favorites: Favorite[],
  catalog: IndexedCatalog,
  since: Date,
): Promise<EbayScanResult> {
  const candidates: EbayCandidate[] = [];
  let checked = 0;
  for (const favorite of favorites) {
    // A sealed favorite searches eBay for the product, not a card —
    // same 15-minute cadence, same freshness window, same dedupe.
    const sealed = findSealedProduct(favorite.cardId);
    if (sealed) {
      const result = await searchEbayNewForSealed(sealed, since);
      checked += 1;
      if (!result.ok) continue;
      await recordEbayCheck(userId, favorite.cardId, favorite.printSlug);
      for (const listing of result.listings) {
        candidates.push({ favorite, listing });
      }
      continue;
    }
    const raw = catalog.cards.find((card) => card.id === favorite.cardId);
    if (!raw) continue;
    const result = await searchEbayNew(toPublic(catalog, raw), favorite.printSlug || null, since, favorite.grade);
    checked += 1;
    if (!result.ok) continue;
    await recordEbayCheck(userId, favorite.cardId, favorite.printSlug);
    for (const listing of result.listings) {
      candidates.push({ favorite, listing });
    }
  }
  if (candidates.length === 0) return { alertListings: [], sentRows: [], checked };
  const sentIds = await getSentEbayItemIds(
    userId,
    candidates.map((candidate) => candidate.listing.itemId).filter((itemId): itemId is string => itemId !== null),
  );
  const fresh = filterNewEbayListings(candidates, sentIds, since);
  return {
    alertListings: fresh.map(({ favorite, listing }) => {
      const raw = catalog.cards.find((card) => card.id === favorite.cardId);
      // English display name (Dec 25, ~01:43am — the Shining Mew alert
      // read "ひかるミュウ" because this used raw.name): toPublic
      // returns the catalog alias ("Shining Mew") for Japanese cards,
      // and the set alias ("CoroCoro Comic Promos") the same way.
      // Sealed products have no catalog card — their name comes from
      // the sealed catalog first (main, PR #94).
      const pub = raw ? toPublic(catalog, raw) : null;
      const sealed = findSealedProduct(favorite.cardId);
      const cardName = sealed?.name ?? pub?.name ?? favorite.cardId;
      // Rich identity (Dec 25, ~01:28am): set + number from the catalog,
      // the watched grade (the Browse search was already grade-filtered),
      // the eBay photo first with the catalog art as the fallback.
      // The listing's own English title rides along as the fallback
      // when the catalog has no English name for the card.
      return toAlertListing(listing, cardName, printLabel(favorite.printSlug || null), {
        setName: pub?.setName,
        setNumber: pub?.number,
        gradeLabel: favorite.grade ? `${favorite.grade.company} ${favorite.grade.grade}` : undefined,
        thumbnailUrl: listing.image ?? pub?.small ?? undefined,
        unresolved: raw || sealed ? undefined : true,
        listingTitle: listing.title,
      });
    }),
    sentRows: fresh.map(({ favorite, listing }) => ({
      ebayItemId: listing.itemId as string,
      cardId: favorite.cardId,
      printSlug: favorite.printSlug,
    })),
    checked,
  };
}
