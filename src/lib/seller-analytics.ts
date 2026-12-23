import { dbQuery, isDbNotSetupError } from "./db";
import { isPaymentsNotSetupError } from "./connect";

/**
 * Per-seller dashboard aggregates (slice 15, spec §16.3). The dashboard
 * is the seller's own data only (§9 safety): every query is scoped to
 * one seller_id, and the aggregates count payment-confirmed sales only
 * — the same rule as the comp engine (§20): an unpaid order is not a
 * sale, a refunded or cancelled one stops being one.
 *
 * "Products" is distinct listings with a payment-confirmed sale, and
 * "customers" is distinct buyers of those sales — both from the same
 * orders table checkout already writes, so there is no second reporting
 * pipeline. Non-card products (slice 14) flow through the same orders
 * table, so they appear here automatically once that slice lands; this
 * file never reads listings.product_type and works identically before
 * and after it.
 */

export type SellerSaleRow = {
  listingId: string;
  buyerId: string;
  finalCents: number;
  /** Cents taken off by a coupon on this order, 0 when none. */
  discountCents: number;
  status: string;
  /** Coupon code recorded on the order, null when none. */
  couponCode: string | null;
};

/** A sale counts once its payment is confirmed. */
export function isCountedSaleStatus(status: string): boolean {
  return status === "paid" || status === "shipped" || status === "delivered";
}

export type SellerStats = {
  /** What buyers actually paid on payment-confirmed sales, cents. */
  revenueCents: number;
  /** Payment-confirmed sales. */
  orderCount: number;
  /** Distinct listings with a payment-confirmed sale. */
  productCount: number;
  /** Distinct buyers of payment-confirmed sales. */
  customerCount: number;
  /** Average payment-confirmed order, cents (0 with no sales). */
  averageOrderCents: number;
  /** Coupon dollars given away on payment-confirmed sales, cents. */
  couponDiscountCents: number;
  /** Payment-confirmed sales that used a coupon. */
  couponOrderCount: number;
};

/**
 * Pure: aggregate one seller's sale rows. Seller-scoping happens in
 * the query — this function trusts its input is already one seller's
 * rows and only decides what counts.
 */
export function computeSellerStats(rows: SellerSaleRow[]): SellerStats {
  const counted = rows.filter((row) => isCountedSaleStatus(row.status));
  const revenueCents = counted.reduce((sum, row) => sum + row.finalCents, 0);
  const orderCount = counted.length;
  const productCount = new Set(counted.map((row) => row.listingId)).size;
  const customerCount = new Set(counted.map((row) => row.buyerId)).size;
  const couponRows = counted.filter((row) => row.couponCode !== null);
  const couponDiscountCents = couponRows.reduce((sum, row) => sum + row.discountCents, 0);
  return {
    revenueCents,
    orderCount,
    productCount,
    customerCount,
    averageOrderCents: orderCount === 0 ? 0 : Math.round(revenueCents / orderCount),
    couponDiscountCents,
    couponOrderCount: couponRows.length,
  };
}

export type ReferralStats = {
  /** People who created their Charsi account through this seller's link (users.referred_by). */
  signupCount: number;
  /**
   * Of those sign-ups, people who completed a first payment-confirmed
   * sale or purchase — the event a future referral reward would
   * trigger on. What the reward IS is still undecided, so this counts
   * the trigger, not a payout.
   */
  activatedCount: number;
};

/**
 * One seller's referral numbers (slice 15 redesign, spec §16.3):
 * sign-ups through their link, and how many of those completed a
 * first sale or purchase. Returns null when migration 025 is not
 * applied yet (no referred_by column) or the database is not set up
 * — the dashboard then shows zeros with referralAvailable false,
 * never an error page.
 */
export async function getReferralStats(sellerId: string): Promise<ReferralStats | null> {
  try {
    const signups = await dbQuery<{ count: string }>(`SELECT COUNT(*) AS "count" FROM users WHERE referred_by = $1`, [sellerId]);
    const activated = await dbQuery<{ count: string }>(
      `SELECT COUNT(DISTINCT u.id) AS "count"
         FROM users u
         JOIN orders o ON o.buyer_id = u.id OR o.seller_id = u.id
        WHERE u.referred_by = $1 AND o.status IN ('paid', 'shipped', 'delivered')`,
      [sellerId],
    );
    return {
      signupCount: Number(signups[0]?.count ?? 0),
      activatedCount: Number(activated[0]?.count ?? 0),
    };
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    // A pre-025 database has no referred_by column — the same query
    // fails on the unknown column. Referrals read as unavailable.
    return null;
  }
}

export type SellerDashboard = SellerStats & {
  sellerId: string;
  /** True when migration 023 is applied (coupon columns exist). */
  attributionAvailable: boolean;
  /** People who signed up through this seller's link (migration 025). */
  referralSignupCount: number;
  /** Of those, people who completed a first sale or purchase. */
  referralActivatedCount: number;
  /** True when migration 025 is applied (users.referred_by exists). */
  referralAvailable: boolean;
};

const EMPTY: SellerStats = {
  revenueCents: 0,
  orderCount: 0,
  productCount: 0,
  customerCount: 0,
  averageOrderCents: 0,
  couponDiscountCents: 0,
  couponOrderCount: 0,
};

type SaleDbRow = {
  listingId: string;
  buyerId: string;
  finalCents: number;
  discountCents: number | null;
  status: string;
  couponCode: string | null;
};

/**
 * One seller's dashboard. Returns null when payments (migration 009)
 * is not applied — the page then shows the setup notice instead of
 * zeros. When 023 is not applied yet, the coupon columns do not
 * exist: the query falls back to the pre-023 columns and the
 * dashboard reports the four core numbers with coupon at zero and
 * attributionAvailable false — never an error page. Referral numbers
 * come from migration 025 independently: when 025 is not applied yet
 * they read zero with referralAvailable false.
 */
export async function getSellerDashboard(sellerId: string): Promise<SellerDashboard | null> {
  const referrals = await getReferralStats(sellerId);
  const referral = {
    referralSignupCount: referrals?.signupCount ?? 0,
    referralActivatedCount: referrals?.activatedCount ?? 0,
    referralAvailable: referrals !== null,
  };
  const full = `SELECT
      o.listing_id AS "listingId",
      o.buyer_id AS "buyerId",
      o.final_cents AS "finalCents",
      o.discount_cents AS "discountCents",
      o.status AS "status",
      o.coupon_code AS "couponCode"
    FROM orders o WHERE o.seller_id = $1 ORDER BY o.created_at DESC LIMIT 500`;
  const base = `SELECT
      o.listing_id AS "listingId",
      o.buyer_id AS "buyerId",
      o.final_cents AS "finalCents",
      o.status AS "status"
    FROM orders o WHERE o.seller_id = $1 ORDER BY o.created_at DESC LIMIT 500`;
  try {
    const rows = await dbQuery<SaleDbRow>(full, [sellerId]);
    return {
      sellerId,
      attributionAvailable: true,
      ...referral,
      ...computeSellerStats(
        rows.map((row) => ({
          listingId: row.listingId,
          buyerId: row.buyerId,
          finalCents: row.finalCents,
          discountCents: row.discountCents ?? 0,
          status: row.status,
          couponCode: row.couponCode,
        })),
      ),
    };
  } catch (error) {
    if (isPaymentsNotSetupError(error) || isDbNotSetupError(error)) return null;
    // A pre-023 database has no coupon columns — the same query fails
    // on the unknown column. Fall back to the core numbers.
    try {
      const rows = await dbQuery<SaleDbRow>(base, [sellerId]);
      return {
        sellerId,
        attributionAvailable: false,
        ...referral,
        ...computeSellerStats(
          rows.map((row) => ({
            listingId: row.listingId,
            buyerId: row.buyerId,
            finalCents: row.finalCents,
            discountCents: 0,
            status: row.status,
            couponCode: null,
          })),
        ),
      };
    } catch (fallbackError) {
      if (isPaymentsNotSetupError(fallbackError) || isDbNotSetupError(fallbackError)) return null;
      throw fallbackError;
    }
  }
}

export function emptySellerStats(): SellerStats {
  return { ...EMPTY };
}
