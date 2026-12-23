import { dbOne, dbQuery, isDbNotSetupError } from "./db";
import { discordAccountAgeDays } from "./reputation";

/**
 * Seller badge (slice 12, spec §16.3, §17.3). A Seller badge after a
 * short verification step — NOT a role sold to a user, NOT a paywall
 * on who can sell. Members are never charged for roles or the badge;
 * the server owner pays only the $19/month subscription, and sellers
 * pay the 2% per-sale take (spec §17.4).
 *
 * The verification step (chosen for this slice, kept short on
 * purpose): the seller's Discord account is at least 30 days old AND
 * they attest — one click — that the card is theirs to sell and they
 * agree to Charsi's seller terms. Account age comes from the Discord
 * snowflake itself (reputation.ts), so no lookup is needed; the
 * attestation is the seller's own word, not Charsi's claim. A badge
 * is a trust signal, never a guarantee — same honesty rule as the
 * slice-9 timestamp badge.
 *
 * The badge is per-user, not per-server: one backend identity (§18.1),
 * so a badge earned in one server shows on the seller's listings
 * everywhere. It shows on web listings and in Discord embeds.
 *
 * §25 seam (slice 22 wires emission in; no notifications table, feed,
 * or bell in this slice): grants and revocations go through the single
 * funnels grantSellerBadge / revokeSellerBadge below. The event types
 * are `seller.badge_granted` and `seller.badge_revoked`.
 */

/** Minimum Discord account age for the badge, in days. */
export const SELLER_BADGE_MIN_ACCOUNT_AGE_DAYS = 30;
/** The verification method recorded on the badge row. */
export const SELLER_BADGE_METHOD = "attestation_30d";
/** The badge label, the same words on the web and in Discord embeds. */
export const SELLER_BADGE_LABEL = "✓ Seller badge";

export type SellerBadge = {
  userId: string;
  grantedAt: Date;
  method: string;
  attestedAt: Date | null;
  revokedAt: Date | null;
};

export type BadgeEligibility = {
  eligible: boolean;
  /** Short machine reasons, for the route and the UI — never shown raw to the seller without the human text beside them. */
  reasons: string[];
};

function badgeRow(row: {
  user_id: string;
  granted_at: Date;
  method: string;
  attested_at: Date | null;
  revoked_at: Date | null;
}): SellerBadge {
  return {
    userId: row.user_id,
    grantedAt: row.granted_at,
    method: row.method,
    attestedAt: row.attested_at,
    revokedAt: row.revoked_at,
  };
}

/**
 * Pure: can this seller be badged? The step is short on purpose —
 * a Discord account at least 30 days old, plus the attestation. A
 * seller who already holds a live badge is not eligible again (the
 * grant is idempotent, not an error — see grantSellerBadge).
 */
export function badgeEligibility(input: { accountAgeDays: number | null; attested: boolean; alreadyBadged: boolean }): BadgeEligibility {
  const reasons: string[] = [];
  if (input.alreadyBadged) reasons.push("already-badged");
  if (!input.attested) reasons.push("attestation-required");
  if (input.accountAgeDays == null) reasons.push("unknown-account-age");
  else if (input.accountAgeDays < SELLER_BADGE_MIN_ACCOUNT_AGE_DAYS) reasons.push("account-too-new");
  return { eligible: reasons.length === 0, reasons };
}

/** Pure: the human line for a missing step, in the order the seller should fix them. */
export function badgeEligibilityNote(eligibility: BadgeEligibility): string {
  if (eligibility.eligible) return "You can get the Seller badge — attest below and it is yours.";
  if (eligibility.reasons.includes("already-badged")) return "You already have the Seller badge.";
  if (eligibility.reasons.includes("account-too-new")) return `Your Discord account needs to be at least ${SELLER_BADGE_MIN_ACCOUNT_AGE_DAYS} days old before the Seller badge is available.`;
  if (eligibility.reasons.includes("unknown-account-age")) return "Charsi could not read your Discord account age, so the Seller badge is not available yet.";
  return "Confirm the attestation below to get the Seller badge.";
}

/** Pure: the badge line for a listing or account page — granted date in plain words. */
export function sellerBadgeLine(badge: SellerBadge): string {
  const date = badge.grantedAt.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  return `${SELLER_BADGE_LABEL} — verified ${date}`;
}

/** Pure: the Discord embed field for a badged seller — the same words as the web line. */
export function sellerBadgeEmbedField(badge: SellerBadge): { name: string; value: string } {
  return { name: "Seller", value: sellerBadgeLine(badge) };
}

/** One seller's live badge, or null when they hold none. Null when migration 020 is not applied yet — never an error. */
export async function getSellerBadge(userId: string): Promise<SellerBadge | null> {
  try {
    const row = await dbOne<{
      user_id: string;
      granted_at: Date;
      method: string;
      attested_at: Date | null;
      revoked_at: Date | null;
    }>(
      `SELECT user_id, granted_at, method, attested_at, revoked_at
         FROM seller_badges WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId],
    );
    return row ? badgeRow(row) : null;
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

/** Live badges for a batch of sellers, keyed by user id — one read for a run, the same pattern as the timestamp-photo batch. */
export async function getSellerBadges(userIds: string[]): Promise<Map<string, SellerBadge>> {
  const found = new Map<string, SellerBadge>();
  const ids = [...new Set(userIds.filter(Boolean))];
  if (ids.length === 0) return found;
  try {
    const rows = await dbQuery<{
      user_id: string;
      granted_at: Date;
      method: string;
      attested_at: Date | null;
      revoked_at: Date | null;
    }>(
      `SELECT user_id, granted_at, method, attested_at, revoked_at
         FROM seller_badges WHERE user_id = ANY($1) AND revoked_at IS NULL`,
      [ids],
    );
    for (const row of rows) found.set(row.user_id, badgeRow(row));
    return found;
  } catch (error) {
    if (isDbNotSetupError(error)) return found;
    throw error;
  }
}

/** Whether a seller holds a live badge. False when migration 020 is not applied yet. */
export async function hasSellerBadge(userId: string): Promise<boolean> {
  return (await getSellerBadge(userId)) !== null;
}

export type GrantSellerBadgeResult = {
  granted: boolean;
  badge: SellerBadge | null;
  eligibility: BadgeEligibility;
  /** The seller's Discord account age in days, or null when the id is not a Discord snowflake. */
  accountAgeDays: number | null;
};

/**
 * THE single funnel for granting the badge — the `seller.badge_granted`
 * event for slice 22. Checks the step (account age + attestation),
 * then records the badge. Idempotent: a seller who already holds a
 * live badge gets that badge back with granted=false, never a second
 * row and never an error. Returns granted=false with the eligibility
 * reasons when the step is not met. False-grant when migration 020 is
 * not applied yet (the badge table is missing) — the route reports it
 * as not-set-up instead of failing.
 */
export async function grantSellerBadge(userId: string, input: { attested: boolean }): Promise<GrantSellerBadgeResult> {
  const accountAgeDays = discordAccountAgeDays(userId);
  const existing = await getSellerBadge(userId);
  const eligibility = badgeEligibility({ accountAgeDays, attested: input.attested, alreadyBadged: existing !== null });
  if (!eligibility.eligible) return { granted: false, badge: existing, eligibility, accountAgeDays };
  try {
    const row = await dbOne<{
      user_id: string;
      granted_at: Date;
      method: string;
      attested_at: Date | null;
      revoked_at: Date | null;
    }>(
      `INSERT INTO seller_badges (user_id, method, attested_at)
       VALUES ($1, $2, now())
       ON CONFLICT (user_id) DO UPDATE
         SET revoked_at = NULL, granted_at = now(), method = EXCLUDED.method, attested_at = now()
       RETURNING user_id, granted_at, method, attested_at, revoked_at`,
      [userId, SELLER_BADGE_METHOD],
    );
    return { granted: true, badge: row ? badgeRow(row) : null, eligibility, accountAgeDays };
  } catch (error) {
    if (isDbNotSetupError(error)) return { granted: false, badge: null, eligibility, accountAgeDays };
    throw error;
  }
}

/**
 * THE single funnel for revoking the badge — the `seller.badge_revoked`
 * event for slice 22. The row stays (audit trail) with revoked_at set;
 * a later re-grant clears it. Returns false when there was no live
 * badge or migration 020 is not applied yet.
 */
export async function revokeSellerBadge(userId: string): Promise<boolean> {
  try {
    const row = await dbOne<{ user_id: string }>(
      `UPDATE seller_badges SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL RETURNING user_id`,
      [userId],
    );
    return row !== null;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}
