/**
 * Affiliate / referral links (slice 15, spec §16.3). A seller gets one
 * referral link; a sale that comes through it is attributed to the
 * referrer on the order (orders.referrer_id, migration 023) and shown
 * on the seller's dashboard.
 *
 * The code IS the seller's Discord user id — the same single identity
 * every other id in the app is, already public on their listings — so
 * there is no separate referral-codes table and no second account
 * system. A buyer opens /r/<sellerId>, Charsi remembers the referrer
 * in a cookie for 30 days, and checkout records it on the order. A
 * direct listing link can carry the same code as ?ref=<sellerId>; the
 * listing page stores it for checkout the same way.
 *
 * The outbound side (Charsi linking OUT to eBay) is the same pattern
 * as the existing TCGplayer affiliate links: affiliateUrl in links.ts
 * tags eBay URLs with the Partner Network campaign id (§24).
 */

/** The seller's referral link: /r/<sellerId> remembers the referrer, then lands on the marketplace. */
export function referralLinkForSeller(origin: string, sellerId: string): string {
  return `${origin.replace(/\/$/, "")}/r/${encodeURIComponent(sellerId)}`;
}

/** A direct link to a listing that also carries the referrer. */
export function referralListingLink(origin: string, listingId: string, sellerId: string): string {
  return `${origin.replace(/\/$/, "")}/listings/${encodeURIComponent(listingId)}?ref=${encodeURIComponent(sellerId)}`;
}

/**
 * Pure: is this referrer code usable on this order? Empty codes and a
 * buyer referring themself are not attribution — anything else is
 * recorded as-is. The referrer is usually the seller themself (they
 * shared their own link); that is the normal case, not self-dealing.
 */
export function normalizeReferrerId(code: string | null | undefined, buyerId: string): string | null {
  const trimmed = (code ?? "").trim();
  if (!trimmed || trimmed.length > 128) return null;
  if (trimmed === buyerId) return null;
  return trimmed;
}

/** Read the referrer cookie (set by /r/<code>) from a raw Cookie header. */
export function referrerFromCookieHeader(cookieHeader: string | null | undefined): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === "charsi_ref") {
      try {
        return decodeURIComponent(rest.join("="));
      } catch {
        return rest.join("=");
      }
    }
  }
  return null;
}

/** The cookie name /r/<code> sets. Kept in one place so the route and checkout agree. */
export const REFERRER_COOKIE = "charsi_ref";
