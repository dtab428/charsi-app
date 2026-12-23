/**
 * Unified seller reputation score (slice 10, spec §19.3). Canonical
 * core logic — no Discord, no Stripe, no channel code in here (spec
 * §22: the connector layer fetches roles and sends the messages; this
 * module only computes the number). Slice 12 reuses it.
 *
 * Inputs, all from data Charsi already has — no new data sources:
 * - completed transactions: orders where the seller's sale completed
 *   (paid / shipped / delivered).
 * - dispute history: orders that went disputed, plus refunds, as
 *   seller. A dispute that was won still counts — it is history, not
 *   a verdict — but a refund counts less than an open dispute.
 * - Discord account age: a Discord user id IS a snowflake, so the
 *   account creation time is encoded in the id itself
 *   ((id >> 22) + 1420070400000, the Discord epoch). No lookup needed.
 * - server roles: role names the seller holds in the guild, read live
 *   by the Discord layer when the score is shown in Discord. On the
 *   web there is no guild context, so roles are empty there and the
 *   score says so — the role part is a Discord-only input until
 *   slice 11's guild config makes the role mapping configurable.
 *
 * Score 0–100, four capped parts: sales 40, disputes 30, account age
 * 15, roles 15. Bands: 90+ Highly trusted, 70+ Trusted, 40+ Building
 * trust, below 40 New seller. A seller with no history scores on age
 * (and roles, in Discord) alone — never a fake middle score.
 */

import { dbQuery, isDbNotSetupError } from "./db";
import { isPaymentsNotSetupError } from "./connect";

/** The Discord epoch (2015-01-01T00:00:00Z) — snowflake timestamps count from here. */
export const DISCORD_EPOCH_MS = 1420070400000;

/** Role names that count as a verified-seller signal (case-insensitive substring). Slice 11's guild config will replace this with per-server mapping. */
const SELLER_ROLE_PATTERN = /seller|verified/i;
/** Role names that count as a staff signal. */
const STAFF_ROLE_PATTERN = /mod|admin|owner|staff|helper/i;

export type ReputationInputs = {
  completedSales: number;
  disputes: number;
  refunds: number;
  /** Days since the Discord account was created, or null when the id is not a Discord snowflake. */
  accountAgeDays: number | null;
  /** Role names the seller holds in the guild (Discord only; empty on the web). */
  roles: string[];
};

export type ReputationBreakdown = {
  sales: number;
  disputes: number;
  accountAge: number;
  roles: number;
};

export type ReputationScore = {
  score: number;
  band: string;
  completedSales: number;
  disputes: number;
  refunds: number;
  accountAgeDays: number | null;
  /** True when the role part could be counted (Discord context); false on the web, where there is no guild. */
  rolesCounted: boolean;
  breakdown: ReputationBreakdown;
};

/** Pure: the creation time encoded in a Discord snowflake id, or null when the id is not one. */
export function discordAccountCreatedAt(userId: string): Date | null {
  if (!/^[0-9]{5,25}$/.test(userId)) return null;
  try {
    const createdMs = Number(BigInt(userId) >> BigInt(22)) + DISCORD_EPOCH_MS;
    if (!Number.isFinite(createdMs) || createdMs <= DISCORD_EPOCH_MS) return null;
    const date = new Date(createdMs);
    if (date.getTime() > Date.now() + 60_000) return null;
    return date;
  } catch {
    return null;
  }
}

/** Pure: whole days since the account was created, or null when the id is not a Discord snowflake. */
export function discordAccountAgeDays(userId: string, now: Date = new Date()): number | null {
  const created = discordAccountCreatedAt(userId);
  if (!created) return null;
  return Math.max(0, Math.floor((now.getTime() - created.getTime()) / 86_400_000));
}

/** Pure: the band for a score. */
export function reputationBand(score: number): string {
  if (score >= 90) return "Highly trusted";
  if (score >= 70) return "Trusted";
  if (score >= 40) return "Building trust";
  return "New seller";
}

/** Pure: the four capped parts, from the inputs. */
export function reputationBreakdown(input: ReputationInputs): ReputationBreakdown {
  const sales = Math.max(0, Math.min(40, Math.floor(input.completedSales) * 4));
  const disputes = Math.max(0, 30 - Math.floor(input.disputes) * 10 - Math.floor(input.refunds) * 5);
  const age = input.accountAgeDays == null ? 0 : input.accountAgeDays < 30 ? 0 : input.accountAgeDays < 180 ? 5 : input.accountAgeDays < 365 ? 10 : 15;
  const hasSellerRole = input.roles.some((role) => SELLER_ROLE_PATTERN.test(role));
  const hasStaffRole = input.roles.some((role) => STAFF_ROLE_PATTERN.test(role));
  const roles = Math.min(15, (hasSellerRole ? 10 : 0) + (hasStaffRole ? 5 : 0));
  return { sales, disputes, accountAge: age, roles };
}

/** Pure: one seller reputation score from the four inputs. */
export function computeReputationScore(input: ReputationInputs): ReputationScore {
  const breakdown = reputationBreakdown(input);
  const score = breakdown.sales + breakdown.disputes + breakdown.accountAge + breakdown.roles;
  return {
    score,
    band: reputationBand(score),
    completedSales: Math.max(0, Math.floor(input.completedSales)),
    disputes: Math.max(0, Math.floor(input.disputes)),
    refunds: Math.max(0, Math.floor(input.refunds)),
    accountAgeDays: input.accountAgeDays,
    rolesCounted: input.roles.length > 0,
    breakdown,
  };
}

/** Pure: the one-line display for a score — the same words in a Discord embed field and on a web listing. */
export function reputationLine(score: ReputationScore): string {
  const sales = `${score.completedSales} completed sale${score.completedSales === 1 ? "" : "s"}`;
  const disputeNote = score.disputes > 0 ? ` · ${score.disputes} dispute${score.disputes === 1 ? "" : "s"}` : "";
  const ageNote = score.accountAgeDays == null ? "" : ` · account ${score.accountAgeDays < 30 ? "under a month" : score.accountAgeDays < 365 ? `${Math.floor(score.accountAgeDays / 30)} months` : `${Math.floor(score.accountAgeDays / 365)}+ years`} old`;
  return `Reputation ${score.score} · ${score.band} · ${sales}${disputeNote}${ageNote}`;
}

/** Pure: the Discord embed field for a seller's reputation. */
export function reputationEmbedField(score: ReputationScore): { name: string; value: string } {
  return { name: "Seller reputation", value: reputationLine(score) };
}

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
