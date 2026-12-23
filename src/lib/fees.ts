/**
 * The fee seam (design Q4): ONE pure function, two call sites, and the
 * decided 1% model.
 *
 * - Fixed-price checkout calls computeFee when the Checkout Session is
 *   created; the result becomes payment_intent_data.application_fee_amount.
 * - Auction winners pay through the same Checkout + webhook path, so the
 *   webhook calls computeFee when checkout.session.completed arrives
 *   with auction metadata (closeAuction stays fee-free — it never sees
 *   the money move).
 *
 * The fee model is DECIDED (Dec 22, spec §17.3): free 30-day pilot,
 * then $19/month server subscription + 1% per sale through Charsi.
 * Members use the site free, and paid perks come later; roles and the
 * Seller badge are never sold to individual users. The 1% is Charsi's
 * take; Stripe's processing (~3%) is separate and who absorbs it is
 * still part of the open dispute / chargeback design (§17.4) — the existing checkout already
 * uses destination charges with application_fee_amount, so the 1%
 * flows through that plumbing, but no live payments move until §17.4
 * is decided. When the model changes, only this function changes —
 * plus the fee display, which reads the same function. No other file
 * computes, displays, or stores a fee.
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
  /** Charsi's fee in cents: 1% of the final price, rounded to the cent. */
  feeCents: number;
  /** What the seller receives in cents. */
  sellerReceivesCents: number;
};

/** Charsi's per-sale take, in basis points: 1% (decided Dec 22, spec §17.3). */
export const PLATFORM_FEE_BPS = 100;

export function computeFee({ finalCents }: FeeInput): FeeResult {
  // 1% of the final price, rounded to the nearest cent — a $0.50 sale
  // takes a 1¢ fee, a $750.00 sale takes $7.50. The seller keeps the rest.
  const feeCents = Math.max(0, Math.round((finalCents * PLATFORM_FEE_BPS) / 10000));
  return { feeCents, sellerReceivesCents: Math.max(0, finalCents - feeCents) };
}
