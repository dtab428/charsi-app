/**
 * The fee seam (design Q4): ONE pure function, two call sites, and the
 * decided 2% model.
 *
 * - Fixed-price checkout calls computeFee when the Checkout Session is
 *   created; the result becomes payment_intent_data.application_fee_amount.
 * - Auction winners pay through the same Checkout + webhook path, so the
 *   webhook calls computeFee when checkout.session.completed arrives
 *   with auction metadata (closeAuction stays fee-free — it never sees
 *   the money move).
 *
 * The fee model is DECIDED (Dec 23, spec §17.4 — supersedes the Dec 22
 * 1% decision): free 30-day pilot, then $19/month server subscription
 * + 2% per sale, paid by the seller, + Stripe ~2.9% + 30¢ (~3%) —
 * about 5% total on a sale. The server owner pays ONLY the $19/month
 * subscription, never the per-sale cut. On a $100 sale that is ~$3.20
 * Stripe + $2.00 Charsi = ~$5.20 total. Members use the site free,
 * and paid perks come later. Stripe's processing (~3%) sits on top,
 * and who bears it is settled by the same decision — the seller
 * bears it, as part of the ~5% total. The existing checkout already uses
 * destination charges with application_fee_amount, so the 2% flows
 * through that plumbing, but no live payments move until §17.4's
 * dispute / chargeback design is decided. When the model changes,
 * only this function changes — plus the fee display, which reads the
 * same function. No other file computes, displays, or stores a fee.
 */
export type FeeInput = {
  /** The final sale price in cents (listing price, or winning bid). */
  finalCents: number;
  /** Discord user id of the buyer — the tier lookup key when tiers land. */
  buyerId: string;
  /** Discord user id of the seller. */
  sellerId: string;
};

export type FeeResult = {
  /** Charsi's fee in cents: 2% of the final price, rounded to the cent. */
  feeCents: number;
  /** What the seller receives in cents. */
  sellerReceivesCents: number;
};

/** Charsi's per-sale take, in basis points: 2% (decided Dec 23, spec §17.4). */
export const PLATFORM_FEE_BPS = 200;

export function computeFee({ finalCents }: FeeInput): FeeResult {
  // 2% of the final price, rounded to the nearest cent — a $0.50 sale
  // takes a 1¢ fee, a $750.00 sale takes $15.00. The seller keeps the rest.
  const feeCents = Math.max(0, Math.round((finalCents * PLATFORM_FEE_BPS) / 10000));
  return { feeCents, sellerReceivesCents: Math.max(0, finalCents - feeCents) };
}
