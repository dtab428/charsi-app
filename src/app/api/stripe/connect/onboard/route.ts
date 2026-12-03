import { dbErrorResponse, guardWrite, noStore } from "@/lib/market-guard";
import { appOrigin } from "@/lib/session";
import { createOnboardingLink } from "@/lib/connect";

/**
 * Start (or resume) Stripe Connect Express onboarding for the seller.
 * Creates the Express account on first call, then returns an Account
 * Link URL for Stripe's hosted onboarding flow. The seller lands back
 * on /account when they finish. No bank or identity data ever touches
 * Charsi — it all happens inside Stripe.
 */
export async function POST(request: Request) {
  const checked = await guardWrite(request, "stripe-connect");
  if ("response" in checked) return checked.response;
  try {
    const origin = appOrigin(request);
    const link = await createOnboardingLink(checked.user.id, origin);
    return Response.json({ url: link.url, accountId: link.accountId, status: link.status }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
