import { stripeStatus } from "@/lib/stripe";

/** Stripe status only — test, live, mismatched, or unconfigured. No keys are ever exposed. */
export async function GET() {
  return Response.json({ status: stripeStatus() }, { headers: { "cache-control": "private, no-store" } });
}
