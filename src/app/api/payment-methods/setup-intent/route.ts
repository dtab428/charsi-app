import { NextResponse } from "next/server";
import { getOrCreateStripeCustomer } from "@/lib/connect";
import { dbErrorResponse, guardWrite, noStore } from "@/lib/market-guard";
import { createCardSetupIntent } from "@/lib/saved-payment-methods";
import { stripeStatus } from "@/lib/stripe";

/**
 * POST /api/payment-methods/setup-intent — start adding a card.
 * Creates a SetupIntent (usage off_session, so the card can be
 * charged later at trial end without the owner present) for the
 * caller's Stripe customer and returns its client secret for
 * Stripe.js in the browser. No card data ever touches Charsi — the
 * card is typed into Stripe's Payment Element and confirmed there.
 *
 * Test mode only: live payments are not enabled yet, and without
 * Stripe keys there is nothing to set up against. The client shows
 * the add-card form only when a publishable key is present.
 */
export async function POST(request: Request) {
  const checked = await guardWrite(request, "payment-methods");
  if ("response" in checked) return checked.response;
  try {
    const status = stripeStatus();
    if (status === "live") {
      return NextResponse.json({ error: "Live payments are not enabled yet — your 30-day pilot still runs." }, { status: 503, headers: noStore });
    }
    if (status !== "test") {
      return NextResponse.json({ error: "Stripe is not connected here yet — saved cards need Stripe test mode (Preview)." }, { status: 503, headers: noStore });
    }
    const customerId = await getOrCreateStripeCustomer(checked.user.id);
    if (!customerId) {
      return NextResponse.json({ error: "Saved cards need the payments database (migration 009) before they can be stored." }, { status: 503, headers: noStore });
    }
    const intent = await createCardSetupIntent(customerId, checked.user.id);
    return NextResponse.json({ clientSecret: intent.clientSecret, customerId }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
