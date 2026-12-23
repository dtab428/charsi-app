/**
 * Affiliate / referral links (slice 15, spec §16.3, redesigned Dec 22).
 *
 * Attribution happens at SIGN-UP, not at purchase: a /r/ link cannot
 * attribute a purchase — the path disappears once the visitor lands,
 * so "anyone who buys through that link counts on the order" was wrong
 * as designed. The correct flow: a visitor opens /r/<sellerId>, Charsi
 * remembers the referrer in a cookie for 30 days, and when they create
 * their account through Discord OAuth the referrer is recorded on
 * their account at creation (users.referred_by, migration 025) — the
 * code is persisted through the OAuth flow inside the sealed state
 * payload (see src/app/api/auth/discord). Rewards trigger on the
 * referred user's later actions (first sale / purchase). What the
 * reward IS is an open question for Dan — nothing here hard-codes one.
 *
 * The code IS the seller's Discord user id — the same single identity
 * every other id in the app is, already public on their listings — so
 * there is no separate referral-codes table and no second account
 * system. A direct listing link can carry the same code as
 * ?ref=<sellerId>; the listing page stores it in the same cookie, so a
 * later sign-in attributes the same way.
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
 * Pure: is this string a referral code at all? A code is a Discord
 * user id (5–25 digits) — the same shape the sign-in callback
 * validates a user id with. Anything else is not a referrer, just a
 * mistyped or tampered link, and is dropped wherever it is read.
 */
export function isReferrerCode(code: string | null | undefined): code is string {
  return typeof code === "string" && /^[0-9]{5,25}$/.test(code.trim());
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

/**
 * Pure: the referrer to record on a newly created account. The code
 * must be a real referral code (a Discord user id) and must not be
 * the new user referring themself — anything else records as no
 * referrer. Used by the Discord OAuth callback, the one place a
 * referred_by is ever written.
 */
export function referrerForSignup(code: string | null | undefined, newUserId: string): string | null {
  if (!isReferrerCode(code)) return null;
  return normalizeReferrerId(code, newUserId);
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

/** The cookie name /r/<code> sets. Kept in one place so the route and sign-in agree. */
export const REFERRER_COOKIE = "charsi_ref";
