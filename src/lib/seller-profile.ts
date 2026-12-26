/**
 * Public seller profiles (v1, Dec 25): a seller's identity plus their
 * listings — the eBay seller page equivalent. Client-safe: no database
 * import here, so header/listing components can link to a profile.
 * Server reads live in ./seller-profile-store.
 *
 * CUSTOMIZATION SEAM (later, not v1): a future `users.profile` (background,
 * SVG flourishes) renders inside the profile header section on
 * /sellers/[id] — the header is one block, so the flair slots in there
 * without touching the listings below.
 */

/** Public URL of a seller's profile page. */
export function sellerHref(sellerId: string): string {
  return `/sellers/${encodeURIComponent(sellerId)}`;
}

/** Public URL of a seller's feedback detail page — the breakdown behind the listing-page chip. */
export function sellerFeedbackHref(sellerId: string): string {
  return `${sellerHref(sellerId)}/feedback`;
}

export type SellerUserRow = {
  id: string;
  /** May be blank: the users row defaults name to ''. */
  name: string;
  avatarUrl: string | null;
  /** The raw Discord username (dtab428) — the handle buyers use to find the seller. Null before migration 044 or when never stored. */
  username: string | null;
  /** ISO date (YYYY-MM-DD) the seller first signed in, or null. */
  memberSince: string | null;
};

export type SellerProfileIdentity = {
  /** False when neither the users row nor any listing names this seller. */
  known: boolean;
  name: string;
  /** The raw Discord username, when known. */
  username: string | null;
  avatarUrl: string | null;
  memberSince: string | null;
};

/**
 * Resolve what the profile page shows for a seller. The users row (a
 * Discord sign-in) is the source of truth; a seller who never signed in
 * — e.g. a Discord-imported draft — is still known from their listings,
 * so the page works for them too, just without a member-since date.
 */
export function resolveSellerProfile(input: {
  user: SellerUserRow | null;
  latestListing: { sellerName: string; sellerAvatar: string | null } | null;
}): SellerProfileIdentity {
  const { user, latestListing } = input;
  if (!user && !latestListing) {
    return { known: false, name: "Seller", username: null, avatarUrl: null, memberSince: null };
  }
  const name =
    user?.name.trim() !== "" && user?.name
      ? user.name
      : (latestListing?.sellerName ?? "Seller");
  return {
    known: true,
    name,
    username: user?.username ?? null,
    avatarUrl: user?.avatarUrl ?? latestListing?.sellerAvatar ?? null,
    memberSince: user?.memberSince ?? null,
  };
}
