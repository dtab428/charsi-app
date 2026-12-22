import { matchNewListings, type Favorite, type RecentListing } from "./favorites-store";

/**
 * Wishlist-match notifications for the Discord pull (slice 8, spec
 * §15.2). Canonical core logic — pure matching, no Discord calls in
 * here (spec §22: the pull cron route sends the DMs; this module only
 * decides who gets one). A scraped post that matches a card on another
 * user's wishlist (card + grade when the favorite is grade-scoped)
 * earns that user one DM for the pull run.
 *
 * Rules, same as the daily favorites alerts: one DM per user per run
 * at most, never the same listing twice (the caller's `sentIds` per
 * user are the listing_alerts dedupe rows), never the post's own
 * author. The caller records the sent rows only for users whose DM
 * actually delivered.
 *
 * Identity (§22): user ids are opaque backend ids here — this module
 * never assumes a user id is a Discord id.
 */

export type WishlistUser = {
  userId: string;
  favorites: Favorite[];
};

export type DraftedPostListing = RecentListing & {
  /** The Discord post author's backend user id — never DM'd about their own post. */
  authorId: string;
};

/**
 * Pure: group drafted Discord listings by the wishlist users they
 * match. Returns one entry per user, each with the matched listings
 * (newest first). A user with no match, or whose matches were all
 * already sent, is left out.
 */
export function wishlistMatchesForDrafts(
  drafts: DraftedPostListing[],
  users: WishlistUser[],
  sentIdsByUser: Map<string, Set<string>>,
  since: Date,
): Map<string, RecentListing[]> {
  const out = new Map<string, RecentListing[]>();
  if (drafts.length === 0 || users.length === 0) return out;
  for (const user of users) {
    if (user.favorites.length === 0) continue;
    const others = drafts.filter((draft) => draft.authorId !== user.userId);
    if (others.length === 0) continue;
    const sent = sentIdsByUser.get(user.userId) ?? new Set<string>();
    const matched = matchNewListings(user.favorites, others, sent, since);
    const listings = matched
      .flatMap((favorite) => favorite.listings)
      .filter((listing, index, all) => all.findIndex((entry) => entry.id === listing.id) === index)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    if (listings.length > 0) out.set(user.userId, listings);
  }
  return out;
}
