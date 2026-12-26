/**
 * Seller feedback, server side (Dec 25, 2026 — the eBay-style
 * replacement for the removed reputation tiers). The pure
 * computation lives in `./seller-feedback` (import-free,
 * client-safe); this module adds the database reads. Server
 * components and lib code import from here; client components must
 * import from `./seller-feedback` — importing this file into a
 * client bundle pulls `pg` in and breaks the production build.
 */

import { dbQuery, isDbNotSetupError } from "./db";
import { isPaymentsNotSetupError } from "./connect";

export * from "./seller-feedback";
import { computeSellerFeedback, discordAccountAgeDays, type SellerFeedback, type SellerFeedbackStats } from "./seller-feedback";

/**
 * The seller's order history (migration 009). Completed = paid /
 * shipped / delivered as seller; disputes = disputed as seller;
 * refunds = refunded as seller. Zeros when payments are not set up —
 * a seller with no Charsi sales yet has no feedback.
 */
export async function getSellerFeedbackStats(sellerId: string): Promise<SellerFeedbackStats> {
  const zero: SellerFeedbackStats = { completedSales: 0, disputes: 0, refunds: 0 };
  try {
    const rows = await dbQuery<{
      completed_sales: string;
      disputes: string;
      refunds: string;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE status IN ('paid', 'shipped', 'delivered')) AS completed_sales,
         COUNT(*) FILTER (WHERE status = 'disputed') AS disputes,
         COUNT(*) FILTER (WHERE status = 'refunded') AS refunds
         FROM orders WHERE seller_id = $1`,
      [sellerId],
    );
    const row = rows[0];
    if (!row) return zero;
    return {
      completedSales: Number(row.completed_sales) || 0,
      disputes: Number(row.disputes) || 0,
      refunds: Number(row.refunds) || 0,
    };
  } catch (error) {
    if (isPaymentsNotSetupError(error) || isDbNotSetupError(error)) return zero;
    throw error;
  }
}

/** One seller's eBay-style feedback. Account age comes from the Discord snowflake itself — no lookup is needed. */
export async function getSellerFeedback(sellerId: string): Promise<SellerFeedback> {
  const stats = await getSellerFeedbackStats(sellerId);
  return computeSellerFeedback(stats, discordAccountAgeDays(sellerId));
}
