/**
 * The fee seam (design Q4): ONE pure function, two call sites, zero
 * percentages today.
 *
 * - Fixed-price checkout calls computeFee when the Checkout Session is
 *   created; the result becomes payment_intent_data.application_fee_amount.
 * - Auction winners pay through the same Checkout + webhook path, so the
 *   webhook calls computeFee when checkout.session.completed arrives
 *   with auction metadata (closeAuction stays fee-free — it never sees
 *   the money move).
 *
 * Today the fee model is undecided (Dan's open question: lower seller
 * fees than eBay's ~13.75%, maybe split buyer/seller, with buy-volume
 * tiers unlocking a higher cashout %). Until it lands, the fee is zero
 * and the seller receives the full final price. When it lands, only
 * this function changes — plus the fee display, which reads the same
 * function. No other file computes, displays, or stores a fee.
 *
 * Who absorbs Stripe's processing cost (2.9% + 30¢) is part of the fee
 * model decision and is deliberately NOT decided here.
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
  /** Charsi's fee in cents. Zero until the fee model lands. */
  feeCents: number;
  /** What the seller receives in cents. */
  sellerReceivesCents: number;
};

export function computeFee({ finalCents }: FeeInput): FeeResult {
  // No fee model yet: the seller keeps the full price.
  return { feeCents: 0, sellerReceivesCents: finalCents };
}
