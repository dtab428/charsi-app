import { NextResponse } from "next/server";
import { getOrCreateStripeCustomer } from "@/lib/connect";
import { dbErrorResponse, guardAuthed, guardWrite, noStore } from "@/lib/market-guard";
import {
  listSavedPaymentMethods,
  recordSavedPaymentMethod,
  verifyPaymentMethodForCustomer,
} from "@/lib/saved-payment-methods";
import { getStripe, stripeStatus } from "@/lib/stripe";

/**
 * GET /api/payment-methods — the caller's saved cards (brand, last4,
 * expiry, default). Never a full card number: Charsi stores only the
 * Stripe payment-method id + display fields (migration 043).
 *
 * POST /api/payment-methods — record a card Stripe already attached
 * to the caller's customer (after a SetupIntent confirm in the
 * browser). The body carries only { paymentMethodId }; the route
 * verifies the method really belongs to the caller's Stripe customer
 * before trusting it, then records the display fields Stripe
 * returns. The first card saved becomes the default.
 */
export async function GET(request: Request) {
  const checked = await guardAuthed(request, "payment-methods");
  if ("response" in checked) return checked.response;
  try {
    const cards = await listSavedPaymentMethods(checked.user.id);
    return NextResponse.json({ cards }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const checked = await guardWrite(request, "payment-methods");
  if ("response" in checked) return checked.response;
  try {
    const body = (await request.json().catch(() => null)) as { paymentMethodId?: unknown } | null;
    const paymentMethodId = typeof body?.paymentMethodId === "string" ? body.paymentMethodId.trim() : "";
    if (!paymentMethodId) {
      return NextResponse.json({ error: "No card was sent — add a card first, then try again." }, { status: 400, headers: noStore });
    }
    if (stripeStatus() === "live") {
      return NextResponse.json({ error: "Live payments are not enabled yet — your 30-day pilot still runs." }, { status: 503, headers: noStore });
    }
    const customerId = await getOrCreateStripeCustomer(checked.user.id);
    if (!customerId) {
      return NextResponse.json({ error: "Saved cards need the payments database (migration 009) before they can be stored." }, { status: 503, headers: noStore });
    }
    const verified = await verifyPaymentMethodForCustomer(paymentMethodId, customerId);
    if (!verified) {
      return NextResponse.json({ error: "That card couldn’t be verified — it may belong to another account. Try adding it again." }, { status: 400, headers: noStore });
    }
    const card = await recordSavedPaymentMethod({
      userId: checked.user.id,
      stripeCustomerId: customerId,
      stripePaymentMethodId: paymentMethodId,
      brand: verified.brand,
      last4: verified.last4,
      expMonth: verified.expMonth,
      expYear: verified.expYear,
    });
    if (!card) {
      return NextResponse.json({ error: "That card didn’t save — the payments database (migration 043) isn’t applied yet." }, { status: 503, headers: noStore });
    }
    if (card.isDefault) {
      // Keep Stripe's customer default in step with ours, best effort
      // — the DB row is the default marker; this is a convenience.
      await getStripe()
        .customers.update(customerId, { invoice_settings: { default_payment_method: paymentMethodId } })
        .catch(() => null);
    }
    return NextResponse.json({ ok: true, card }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
