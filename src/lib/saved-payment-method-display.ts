/**
 * Saved-card display bits — client-safe on purpose. The server lib
 * (src/lib/saved-payment-methods.ts) imports "pg" and the Stripe
 * server SDK, which cannot be bundled into a client component; the
 * picker (a "use client" component) imports ONLY this file for the
 * type and the label. Keep this file free of server imports.
 */

export type SavedPaymentMethod = {
  id: string;
  stripePaymentMethodId: string;
  stripeCustomerId: string;
  brand: string | null;
  last4: string;
  expMonth: number | null;
  expYear: number | null;
  isDefault: boolean;
  createdAt: string;
};

/** Pure: "Visa •• 4242 · exp 12/28" — the display line for a saved card. Brand/last4/expiry only; never a full number. */
export function paymentMethodLabel(pm: Pick<SavedPaymentMethod, "brand" | "last4" | "expMonth" | "expYear">): string {
  const brand = pm.brand ? pm.brand.charAt(0).toUpperCase() + pm.brand.slice(1) : "Card";
  const exp = pm.expMonth && pm.expYear ? ` · exp ${String(pm.expMonth).padStart(2, "0")}/${String(pm.expYear).slice(-2)}` : "";
  return `${brand} •• ${pm.last4}${exp}`;
}
