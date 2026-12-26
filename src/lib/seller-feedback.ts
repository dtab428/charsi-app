/**
 * Seller feedback, eBay-style (Dec 25, 2026 — Dan: the gamified
 * reputation tiers go; standard feedback like eBay has).
 *
 * Client-safe: this module imports NOTHING — no database, no Stripe,
 * no Discord. That is the whole point of the split: the seller chips
 * on a listing page are a client component, and importing a
 * server-only module pulls `pg` (via `./db`) into the browser
 * bundle, which breaks the production build (Dec 25, 2026: PR #113
 * did exactly that with the old reputation module). Anything a
 * client component needs from feedback lives here; the database
 * reads live in `./seller-feedback-store`.
 *
 * Charsi records NO positive / neutral / negative feedback rows, so
 * nothing here invents one. Feedback is derived from the orders
 * table (migration 009) only, and the derivation is stated on the
 * feedback detail page — never a made-up percentage or count:
 *  - feedback count = completed sales + disputed orders (the
 *    transactions that produced a feedback signal)
 *  - positive % = completed sales / feedback count — null while
 *    there is no feedback yet, never a fake 100%
 *  - feedback score = completed sales − disputes (eBay's formula:
 *    positives minus negatives)
 *  - refunds are counted NEITHER way — money back is not
 *    necessarily a bad experience — they are shown separately in
 *    the breakdown.
 *
 * No tiers, no bands, no points, no progress — the old 0–100 score
 * and its "New seller / Building trust / Trusted / Highly trusted"
 * bands were deleted with this slice.
 */

/** The Discord epoch (2015-01-01T00:00:00Z) — snowflake timestamps count from here. */
export const DISCORD_EPOCH_MS = 1420070400000;

/** The seller's order history, as read from the orders table. */
export type SellerFeedbackStats = {
  completedSales: number;
  disputes: number;
  refunds: number;
};

/** One seller's eBay-style feedback, derived from real orders only. */
export type SellerFeedback = {
  completedSales: number;
  disputes: number;
  refunds: number;
  /** Transactions that produced a feedback signal: completed + disputed. */
  feedbackCount: number;
  /** eBay-style feedback score: positives minus negatives. */
  feedbackScore: number;
  /** Percent positive, to one decimal — null while there is no feedback yet. */
  positivePercent: number | null;
  /** Days since the Discord account was created, or null when the id is not a Discord snowflake. */
  accountAgeDays: number | null;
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

/** Pure: "under a month" / "N months" / "N+ years", or null when the age is unknown. */
export function accountAgeLabel(accountAgeDays: number | null): string | null {
  if (accountAgeDays == null) return null;
  if (accountAgeDays < 30) return "under a month";
  if (accountAgeDays < 365) return `${Math.floor(accountAgeDays / 30)} months`;
  return `${Math.floor(accountAgeDays / 365)}+ years`;
}

/** Pure: a positive percent as eBay shows it — "100%", "98.6%", never "98.60%". */
export function formatPositivePercent(positivePercent: number): string {
  const rounded = Math.round(positivePercent * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}%`;
}

/** Pure: one seller's feedback from their order stats and account age. */
export function computeSellerFeedback(stats: SellerFeedbackStats, accountAgeDays: number | null): SellerFeedback {
  const completedSales = Math.max(0, Math.floor(stats.completedSales));
  const disputes = Math.max(0, Math.floor(stats.disputes));
  const refunds = Math.max(0, Math.floor(stats.refunds));
  const feedbackCount = completedSales + disputes;
  return {
    completedSales,
    disputes,
    refunds,
    feedbackCount,
    feedbackScore: completedSales - disputes,
    positivePercent: feedbackCount === 0 ? null : Math.round((completedSales / feedbackCount) * 1000) / 10,
    accountAgeDays,
  };
}

/** Pure: the one-line display for feedback — the same words in a Discord embed field and on a web listing. */
export function feedbackLine(feedback: SellerFeedback): string {
  const base =
    feedback.positivePercent == null
      ? "No feedback yet"
      : `${formatPositivePercent(feedback.positivePercent)} positive feedback · ${feedback.feedbackCount} feedback`;
  const age = accountAgeLabel(feedback.accountAgeDays);
  const ageNote = age == null ? "" : ` · account ${age} old`;
  return `${base}${ageNote}`;
}

/** Pure: the Discord embed field for a seller's feedback. */
export function feedbackEmbedField(feedback: SellerFeedback): { name: string; value: string } {
  return { name: "Seller feedback", value: feedbackLine(feedback) };
}
