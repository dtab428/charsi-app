import { stripeStatus } from "@/lib/stripe";

/** Test-mode status only — no keys are ever exposed. */
export async function GET() {
  return Response.json({ status: stripeStatus() }, { headers: { "cache-control": "private, no-store" } });
}
