/**
 * Unified seller reputation score (slice 10, spec §19.3) — server
 * side. The pure computation lives in `./reputation-pure` (import-
 * free, client-safe); this module re-exports it and adds the
 * database reads. Server components and lib code import from here;
 * client components must import from `./reputation-pure` — importing
 * this file into a client bundle pulls `pg` in and breaks the
 * production build (Dec 25, 2026: PR #113 did exactly that).
 */

import { dbQuery, isDbNotSetupError } from "./db";
import { isPaymentsNotSetupError } from "./connect";

export * from "./reputation-pure";
import { computeReputationScore, discordAccountAgeDays, type ReputationScore } from "./reputation-pure";

export type SellerReputationStats = {
  completedSales: number;
  disputes: number;
  refunds: number;
};

/**
 * The seller's order history (migration 009). Completed = paid /
 * shipped / delivered as seller; disputes = disputed as seller;
 * refunds = refunded as seller. Zeros when payments are not set up —
 * a seller with no Charsi sales yet scores on age (and roles) alone.
 */
export async function getSellerReputationStats(sellerId: string): Promise<SellerReputationStats> {
  const zero: SellerReputationStats = { completedSales: 0, disputes: 0, refunds: 0 };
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

/**
 * One seller's full reputation score. `roles` are the role names the
 * seller holds in the guild being viewed from — pass [] on the web,
 * where there is no guild, and the role part scores 0.
 */
export async function getSellerReputation(sellerId: string, roles: string[] = []): Promise<ReputationScore> {
  const stats = await getSellerReputationStats(sellerId);
  return computeReputationScore({
    completedSales: stats.completedSales,
    disputes: stats.disputes,
    refunds: stats.refunds,
    accountAgeDays: discordAccountAgeDays(sellerId),
    roles,
  });
}
