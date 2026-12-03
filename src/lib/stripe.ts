import Stripe from "stripe";

/**
 * Stripe, test mode only. Slice 1 never moves real money: the client refuses
 * to initialise unless `STRIPE_SECRET_KEY` starts with `sk_test_`. A live
 * key (`sk_live_…`) is treated as misconfiguration, not as a key to use —
 * if one is ever pasted in by mistake, every Stripe call fails loudly
 * instead of charging a real card.
 *
 * No Stripe secret is ever logged or sent to the client. The publishable key
 * is only read when it is a test key (`pk_test_…`).
 */
export type StripeStatus = "unconfigured" | "test" | "live-refused";

export function stripeStatus(): StripeStatus {
  const key = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
  if (!key) return "unconfigured";
  if (key.startsWith("sk_test_")) return "test";
  return "live-refused";
}

export function stripePublishableKey(): string | null {
  const key = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.trim() ?? "";
  return key.startsWith("pk_test_") ? key : null;
}

let client: Stripe | null = null;

export function getStripe(): Stripe {
  if (stripeStatus() !== "test") {
    throw new Error("Stripe is not connected in test mode. Set STRIPE_SECRET_KEY to a test key (sk_test_…). Live keys are refused.");
  }
  if (!client) client = new Stripe(process.env.STRIPE_SECRET_KEY as string);
  return client;
}
