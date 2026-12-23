import { dbOne, dbQuery, isDbNotSetupError } from "./db";
import { isPaymentsNotSetupError } from "./connect";

/**
 * Coupons / discounts (slice 15, spec §16.3). One coupon model: a code
 * plus a percent off or a fixed amount off, with an optional expiry and
 * an optional usage limit. A seller creates coupons for their own
 * listings; a buyer applies one at checkout (test mode) and the order
 * records the code + discount.
 *
 * §25 seam (slice 22 wires the notification feed in): a coupon being
 * used is the notifiable event `coupon.used`. Its creation lives in
 * exactly ONE place — reserveCouponUse below, called only from the
 * checkout route — so slice 22 wires emission in there without a
 * rewrite. No notifications table, feed, or bell is built here.
 */

/** Codes are uppercase letters, digits and hyphens, 3–32 chars. */
export const COUPON_CODE_PATTERN = /^[A-Z0-9-]{3,32}$/;

/** A coupon code as the buyer typed it, cleaned up for lookup. */
export function normalizeCouponCode(code: string): string {
  return code.trim().toUpperCase();
}

export type CouponKind = "percent" | "fixed";

export type CouponInput = {
  code: string;
  kind: CouponKind;
  /** percent: 1–100. fixed: cents off. */
  amount: number;
  /** ISO date string, or null/empty for no expiry. */
  expiresAt?: string | null;
  /** Max uses, or null/empty for unlimited. */
  usageLimit?: number | null;
};

/** Validate a seller's coupon form. Null when it is good to create. */
export function validateCouponInput(input: CouponInput): string | null {
  const code = normalizeCouponCode(input.code);
  if (!COUPON_CODE_PATTERN.test(code)) return "Use 3–32 letters, numbers or hyphens for the code.";
  if (input.kind !== "percent" && input.kind !== "fixed") return "Pick percent off or a fixed amount off.";
  if (!Number.isInteger(input.amount) || input.amount <= 0) return "Enter an amount above zero.";
  if (input.kind === "percent" && input.amount > 100) return "Percent off can’t be more than 100.";
  if (input.kind === "fixed" && input.amount > 10000000) return "A fixed discount can’t be more than $100,000.";
  if (input.expiresAt) {
    const at = Date.parse(input.expiresAt);
    if (!Number.isFinite(at)) return "That expiry date doesn’t parse.";
    if (at <= Date.now()) return "The expiry has to be in the future.";
  }
  if (input.usageLimit !== null && input.usageLimit !== undefined) {
    if (!Number.isInteger(input.usageLimit) || input.usageLimit <= 0) return "The usage limit has to be a whole number above zero.";
  }
  return null;
}

export type Coupon = {
  id: string;
  sellerId: string;
  code: string;
  kind: CouponKind;
  amount: number;
  expiresAt: string | null;
  usageLimit: number | null;
  usedCount: number;
  createdAt: string;
};

/** Pure: can this coupon be used right now? (Expiry + usage limit.) */
export function couponUsability(coupon: Coupon, now: Date = new Date()): string | null {
  if (coupon.expiresAt && Date.parse(coupon.expiresAt) <= now.getTime()) return "That coupon has expired.";
  if (coupon.usageLimit !== null && coupon.usedCount >= coupon.usageLimit) return "That coupon has been used up.";
  return null;
}

/**
 * Pure: the discount for a price, in cents. A percent rounds down; a
 * fixed amount never takes the price below $0.50, so the discounted
 * total stays payable through Stripe.
 */
export function computeCouponDiscount(coupon: Pick<Coupon, "kind" | "amount">, priceCents: number): number {
  if (priceCents <= 50) return 0;
  const raw = coupon.kind === "percent" ? Math.floor((priceCents * coupon.amount) / 100) : coupon.amount;
  return Math.max(0, Math.min(raw, priceCents - 50));
}

/**
 * Pure: apply a coupon to a checkout price. Returns the discount and
 * the new total, or the reason it cannot be used. The caller checks
 * the coupon belongs to the listing's seller before calling this.
 */
export function applyCouponToPrice(
  coupon: Coupon,
  priceCents: number,
  now: Date = new Date(),
): { discountCents: number; finalCents: number } | { error: string } {
  const unusable = couponUsability(coupon, now);
  if (unusable) return { error: unusable };
  const discountCents = computeCouponDiscount(coupon, priceCents);
  if (discountCents <= 0) return { error: "That coupon takes nothing off this price." };
  return { discountCents, finalCents: priceCents - discountCents };
}

type CouponDbRow = {
  id: string;
  sellerId: string;
  code: string;
  kind: CouponKind;
  amount: number;
  expiresAt: string | null;
  usageLimit: number | null;
  usedCount: number;
  createdAt: string;
};

const COUPON_COLS = `id, seller_id AS "sellerId", code, kind, amount,
  expires_at AS "expiresAt", usage_limit AS "usageLimit",
  used_count AS "usedCount", created_at AS "createdAt"`;

/** Create a coupon for the seller. Null when migration 023 is not applied. */
export async function createCoupon(sellerId: string, input: CouponInput): Promise<Coupon | null> {
  const error = validateCouponInput(input);
  if (error) throw new Error(error);
  try {
    const row = await dbOne<CouponDbRow>(
      `INSERT INTO seller_coupons (seller_id, code, kind, amount, expires_at, usage_limit)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (seller_id, code) DO NOTHING
       RETURNING ${COUPON_COLS}`,
      [
        sellerId,
        normalizeCouponCode(input.code),
        input.kind,
        input.amount,
        input.expiresAt ? new Date(input.expiresAt).toISOString() : null,
        input.usageLimit ?? null,
      ],
    );
    return row ?? null;
  } catch (error) {
    if (isPaymentsNotSetupError(error) || isDbNotSetupError(error)) return null;
    throw error;
  }
}

/** The seller's coupons, newest first. Empty when 023 is not applied. */
export async function listCouponsForSeller(sellerId: string): Promise<Coupon[]> {
  try {
    return await dbQuery<CouponDbRow>(`SELECT ${COUPON_COLS} FROM seller_coupons WHERE seller_id = $1 ORDER BY created_at DESC`, [sellerId]);
  } catch (error) {
    if (isPaymentsNotSetupError(error) || isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** One of the seller's coupons by code (case-insensitive). Null when there is none / 023 is missing. */
export async function getCouponForSeller(sellerId: string, code: string): Promise<Coupon | null> {
  try {
    return await dbOne<CouponDbRow>(`SELECT ${COUPON_COLS} FROM seller_coupons WHERE seller_id = $1 AND code = $2`, [sellerId, normalizeCouponCode(code)]);
  } catch (error) {
    if (isPaymentsNotSetupError(error) || isDbNotSetupError(error)) return null;
    throw error;
  }
}

/**
 * Reserve one use of a coupon — the §25 `coupon.used` event's single
 * creation point. The increment is atomic and refuses when the usage
 * limit is already reached, so two checkouts racing the last use only
 * ever reserve one. Returns false when the coupon is gone / over its
 * limit / 023 is missing.
 *
 * A use is counted when checkout starts, not when payment confirms:
 * a buyer who abandons checkout keeps the use spent. That is the v1
 * rule (migration 023 header); the dashboard says so.
 */
export async function reserveCouponUse(couponId: string): Promise<boolean> {
  try {
    const rows = await dbQuery<{ id: string }>(
      `UPDATE seller_coupons SET used_count = used_count + 1
        WHERE id = $1 AND (usage_limit IS NULL OR used_count < usage_limit)
        RETURNING id`,
      [couponId],
    );
    return rows.length > 0;
  } catch (error) {
    if (isPaymentsNotSetupError(error) || isDbNotSetupError(error)) return false;
    throw error;
  }
}

/** Give a reserved use back (checkout failed after reserving). Never drops below zero. */
export async function releaseCouponUse(couponId: string): Promise<boolean> {
  try {
    const rows = await dbQuery<{ id: string }>(
      `UPDATE seller_coupons SET used_count = GREATEST(used_count - 1, 0)
        WHERE id = $1 AND used_count > 0
        RETURNING id`,
      [couponId],
    );
    return rows.length > 0;
  } catch (error) {
    if (isPaymentsNotSetupError(error) || isDbNotSetupError(error)) return false;
    throw error;
  }
}
