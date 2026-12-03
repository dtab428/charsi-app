import Stripe from "stripe";

/**
 * Stripe, test or live by key — never by accident.
 *
 * The mode comes from the secret key's prefix (`sk_test_…` / `sk_live_…`),
 * and the expected mode comes from the environment: Vercel Production
 * expects a live key, everything else (Preview, development) expects a
 * test key. A key whose prefix does not match the expected mode is a
 * misconfiguration, and every Stripe call fails loudly instead of
 * charging a real card in the wrong place or a test card in Production.
 * In particular: Preview stays on test keys forever, and a test key in
 * Production is refused.
 *
 * The old `live-refused` guard is gone — live keys are usable in
 * Production now that the payments build is here — but the guard's
 * spirit survives as the mismatch check below.
 *
 * No Stripe secret is ever logged or sent to the client. The publishable
 * key is only returned when its prefix matches the secret key's mode.
 * The webhook secret lives in STRIPE_WEBHOOK_SECRET (one per
 * environment: the live secret for Production, the test secret for
 * Preview) and is never exposed either.
 */
export type StripeMode = "test" | "live";
export type StripeStatus = "unconfigured" | "test" | "live" | "mismatched";

/** The mode the current environment expects: live only in Vercel Production. */
export function stripeExpectedMode(): StripeMode {
  return process.env.VERCEL_ENV === "production" ? "live" : "test";
}

/** The mode of the configured secret key, or null when there is none / it is not a Stripe key. */
export function stripeKeyMode(): StripeMode | null {
  const key = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
  if (key.startsWith("sk_test_")) return "test";
  if (key.startsWith("sk_live_")) return "live";
  return null;
}

export function stripeStatus(): StripeStatus {
  const mode = stripeKeyMode();
  if (!mode) return "unconfigured";
  return mode === stripeExpectedMode() ? mode : "mismatched";
}

/** True when Stripe is usable in this environment (test or live, matching the expected mode). */
export function stripeConfigured(): boolean {
  const status = stripeStatus();
  return status === "test" || status === "live";
}

export function stripePublishableKey(): string | null {
  const mode = stripeKeyMode();
  if (!mode) return null;
  const key = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.trim() ?? "";
  // The publishable key must match the secret key's mode — a test
  // publishable key with a live secret (or the reverse) is refused.
  if (mode === "test") return key.startsWith("pk_test_") ? key : null;
  return key.startsWith("pk_live_") ? key : null;
}

/** The webhook signing secret for this environment, or null when unset. */
export function stripeWebhookSecret(): string | null {
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim() ?? "";
  return secret || null;
}

let client: Stripe | null = null;
let clientMode: StripeMode | null = null;

export function getStripe(): Stripe {
  const status = stripeStatus();
  if (status === "unconfigured") {
    throw new Error("Stripe is not connected. Set STRIPE_SECRET_KEY in Vercel (a test key outside Production, a live key in Production).");
  }
  if (status === "mismatched") {
    const expected = stripeExpectedMode();
    throw new Error(
      `Stripe key does not match this environment: ${expected === "live" ? "Production needs a live key (sk_live_…)" : "this environment needs a test key (sk_test_…)"}. Check STRIPE_SECRET_KEY in Vercel.`,
    );
  }
  const mode = stripeKeyMode() as StripeMode;
  if (!client || clientMode !== mode) {
    client = new Stripe(process.env.STRIPE_SECRET_KEY as string);
    clientMode = mode;
  }
  return client;
}
