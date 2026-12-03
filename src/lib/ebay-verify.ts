import { randomInt } from "node:crypto";
import { dbOne } from "./db";
import { fetchEbayItem, parseEbayItemUrl } from "./ebay-import";
import type { PublicListing } from "./marketplace";

/**
 * Ownership verification for eBay imports (feature 2). v1 is a
 * description-token check and a trust badge, NOT a publish gate: the
 * seller adds a short code to their eBay listing description, Charsi
 * re-fetches the listing through the Browse API and looks for the code.
 * A match marks the Charsi listing verified-owner; anything else stays
 * unverified with a plain message and a retry. The existing publish
 * guard (draft + own-photo rule) is unchanged.
 *
 * Description availability, verified before building: eBay's
 * getItemByLegacyId returns the listing `description` when the call
 * asks for `fieldgroups=PRODUCT` — that field group is what carries
 * `description` (plus image, title, aspects) in the response. The
 * check therefore fetches with `withDescription: true`; without it
 * there is no description to read. See fetchEbayItem in ebay-import.ts.
 *
 * The stronger path — per-user eBay OAuth, seller-name match — is a
 * follow-up, not built here: it needs Dan to register a RuName and
 * connect his eBay account, and there is no encrypted refresh-token
 * storage in the repo yet. See docs/marketplace-slice-2.md.
 */

/** Codes live this long; an expired code needs a fresh one. */
export const VERIFICATION_CODE_TTL_DAYS = 7;
/** Unambiguous alphanumerics — no 0/O, no 1/I — so a code reads cleanly off a listing. */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_BODY_LENGTH = 6;

export type VerificationStatus = "pending" | "verified" | "expired";

export type ImportVerification = {
  listingId: string;
  userId: string;
  code: string;
  status: VerificationStatus;
  /** ISO timestamp the code was issued. */
  createdAt: string;
  /** ISO timestamp the code matched, or null. */
  verifiedAt: string | null;
};

export type VerificationCheck = "matched" | "not-found" | "not-ebay" | "no-description";

const VERIFICATION_COLS = [
  'listing_id AS "listingId"',
  'user_id AS "userId"',
  "code",
  "status",
  `to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"`,
  `to_char(verified_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "verifiedAt"`,
].join(", ");

/** `CHARSI-` + 6 unambiguous alphanumerics, e.g. `CHARSI-K7M2QX`. */
export function generateVerificationCode(): string {
  let body = "";
  for (let i = 0; i < CODE_BODY_LENGTH; i += 1) body += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `CHARSI-${body}`;
}

/** When this code stops counting, as an ISO timestamp. */
export function verificationExpiresAt(createdAt: string | Date): string {
  const issued = createdAt instanceof Date ? createdAt.getTime() : Date.parse(createdAt);
  return new Date(issued + VERIFICATION_CODE_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

/** Pure: has this code passed its 7 days? An unreadable timestamp counts as expired. */
export function isVerificationExpired(createdAt: string | Date, now: Date = new Date()): boolean {
  const issued = createdAt instanceof Date ? createdAt.getTime() : Date.parse(createdAt);
  if (!Number.isFinite(issued)) return true;
  return now.getTime() >= issued + VERIFICATION_CODE_TTL_DAYS * 24 * 60 * 60 * 1000;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Pure: is the code in the listing description? Case-insensitive, and
 * word-boundary aware — a code that is only a substring of a longer
 * word (`XCHARSI-K7M2QX`, `CHARSI-K7M2QXX`) must NOT match. eBay
 * descriptions come back as HTML, so tags are stripped first; only the
 * description is ever searched, never the title.
 */
export function descriptionContainsCode(description: string | null | undefined, code: string): boolean {
  if (!description || !code) return false;
  const text = description.replace(/<[^>]*>/g, " ");
  const pattern = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(code)}(?![A-Za-z0-9])`, "i");
  return pattern.test(text);
}

/**
 * Pure: can this user verify this listing? Returns the route's error
 * (with its status) or null when the check may run. Only the listing's
 * seller, only for listings imported from eBay, only when the listing
 * is still linked to a live eBay URL.
 */
export function canVerifyListing(
  listing: Pick<PublicListing, "sellerId" | "source" | "originRef">,
  userId: string,
): { status: 403 | 422; error: string } | null {
  if (listing.sellerId !== userId) return { status: 403, error: "That listing isn’t yours." };
  if (listing.source !== "ebay") return { status: 422, error: "Only listings imported from eBay can be verified this way." };
  if (!listing.originRef || !parseEbayItemUrl(listing.originRef)) {
    return { status: 422, error: "That listing isn’t linked to an eBay listing anymore." };
  }
  return null;
}

/**
 * Re-fetch the listing the Charsi listing was imported from and look
 * for the code in its description. Returns `not-ebay` when the listing
 * isn't an eBay import, `no-description` when eBay returned no
 * description to read, and `not-found` when the code isn't there — or
 * when the eBay listing ended, since an ended listing has no
 * description left to check. Throws when eBay doesn't answer or the
 * application key is missing, so the caller can answer 502.
 */
export async function verifyListing(
  listing: Pick<PublicListing, "source" | "originRef">,
  code: string,
): Promise<VerificationCheck> {
  if (listing.source !== "ebay" || !listing.originRef) return "not-ebay";
  const legacyItemId = parseEbayItemUrl(listing.originRef);
  if (!legacyItemId) return "not-ebay";
  let item;
  try {
    item = await fetchEbayItem(legacyItemId, fetch, { withDescription: true });
  } catch (error) {
    if (error instanceof Error && /ended or was removed/.test(error.message)) return "not-found";
    throw error;
  }
  if (item.description == null) return "no-description";
  return descriptionContainsCode(item.description, code) ? "matched" : "not-found";
}

/** True when a Postgres error means the table doesn't exist yet (migration 007 not applied). */
export function isMissingTableError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "42P01"
  );
}

/** The verification row for a listing, or null when no code was ever issued. Throws when the table is missing. */
export async function getVerification(listingId: string): Promise<ImportVerification | null> {
  return dbOne<ImportVerification>(`SELECT ${VERIFICATION_COLS} FROM import_verifications WHERE listing_id = $1`, [listingId]);
}

/**
 * Issue a code for a listing, replacing any pending one — one row per
 * listing. The caller checks the existing row first: a live pending
 * code is returned as-is, a verified row is never re-issued.
 */
export async function issueVerificationCode(listingId: string, userId: string): Promise<ImportVerification> {
  const code = generateVerificationCode();
  const row = await dbOne<ImportVerification>(
    `INSERT INTO import_verifications (listing_id, user_id, code, status, created_at, verified_at)
     VALUES ($1, $2, $3, 'pending', now(), NULL)
     ON CONFLICT (listing_id) DO UPDATE
       SET user_id = EXCLUDED.user_id, code = EXCLUDED.code, status = 'pending', created_at = now(), verified_at = NULL
     RETURNING ${VERIFICATION_COLS}`,
    [listingId, userId, code],
  );
  if (!row) throw new Error("That code didn’t save.");
  return row;
}

/** Mark a listing's verification verified. Returns the row, or null when there is none. */
export async function markVerificationVerified(listingId: string, userId: string): Promise<ImportVerification | null> {
  return dbOne<ImportVerification>(
    `UPDATE import_verifications SET status = 'verified', verified_at = COALESCE(verified_at, now())
     WHERE listing_id = $1 AND user_id = $2 RETURNING ${VERIFICATION_COLS}`,
    [listingId, userId],
  );
}

/** Mark a pending verification expired. Returns the row, or null when there is none. */
export async function markVerificationExpired(listingId: string, userId: string): Promise<ImportVerification | null> {
  return dbOne<ImportVerification>(
    `UPDATE import_verifications SET status = 'expired' WHERE listing_id = $1 AND user_id = $2 AND status = 'pending' RETURNING ${VERIFICATION_COLS}`,
    [listingId, userId],
  );
}

/** The verification as the API and the listing page share it — no user id, with the expiry spelled out. */
export function publicVerification(row: ImportVerification): {
  status: VerificationStatus;
  code: string;
  createdAt: string;
  expiresAt: string;
  verifiedAt: string | null;
} {
  return {
    status: row.status,
    code: row.code,
    createdAt: row.createdAt,
    expiresAt: verificationExpiresAt(row.createdAt),
    verifiedAt: row.verifiedAt,
  };
}
