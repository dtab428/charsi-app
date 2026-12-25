import { NextResponse } from "next/server";
import { getOrCreateStripeCustomer } from "@/lib/connect";
import { dbErrorResponse, guardWrite, noStore } from "@/lib/market-guard";
import { getSavedPaymentMethod, setDefaultSavedPaymentMethod } from "@/lib/saved-payment-methods";
import { getStripe } from "@/lib/stripe";

/**
 * POST /api/payment-methods/[id]/default — make this saved card the
 * default. Owner-only (the card must be theirs). Updates the DB
 * default marker and, best effort, the Stripe customer default, so
 * the next subscription or checkout uses it.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const checked = await guardWrite(request, "payment-methods");
  if ("response" in checked) return checked.response;
  try {
    const card = await getSavedPaymentMethod(checked.user.id, id);
    if (!card) {
      return NextResponse.json({ error: "That card isn’t saved on your account." }, { status: 404, headers: noStore });
    }
    const ok = await setDefaultSavedPaymentMethod(checked.user.id, id);
    if (!ok) {
      return NextResponse.json({ error: "That card couldn’t be made the default right now." }, { status: 503, headers: noStore });
    }
    const customerId = await getOrCreateStripeCustomer(checked.user.id).catch(() => null);
    if (customerId) {
      await getStripe()
        .customers.update(customerId, { invoice_settings: { default_payment_method: id } })
        .catch(() => null);
    }
    return NextResponse.json({ ok: true }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
