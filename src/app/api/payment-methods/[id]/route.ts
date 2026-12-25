import { NextResponse } from "next/server";
import { dbErrorResponse, guardWrite, noStore } from "@/lib/market-guard";
import { getSavedPaymentMethod, removeSavedPaymentMethod } from "@/lib/saved-payment-methods";
import { getStripe } from "@/lib/stripe";

/**
 * DELETE /api/payment-methods/[id] — remove a saved card. Owner-only
 * (the card must be theirs). Detaches from Stripe first — Stripe is
 * the source of truth — then deletes the DB row. When the removed
 * card was the default, the newest remaining card becomes the
 * default (removeSavedPaymentMethod).
 *
 * A card that is the payment method for an active subscription
 * cannot be detached: Stripe refuses, and the route answers 409
 * telling the owner to set another card as default first. (Changing
 * a live subscription's default payment method is a follow-up, not
 * this route — the subscription keeps charging the card on file
 * until its default is changed.)
 */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const checked = await guardWrite(request, "payment-methods");
  if ("response" in checked) return checked.response;
  try {
    const card = await getSavedPaymentMethod(checked.user.id, id);
    if (!card) {
      return NextResponse.json({ error: "That card isn’t saved on your account." }, { status: 404, headers: noStore });
    }
    try {
      await getStripe().paymentMethods.detach(id);
    } catch {
      return NextResponse.json(
        { error: "That card is the payment method for an active subscription — set another card as default first, then remove this one." },
        { status: 409, headers: noStore },
      );
    }
    const ok = await removeSavedPaymentMethod(checked.user.id, id);
    if (!ok) {
      return NextResponse.json({ error: "That card couldn’t be removed right now." }, { status: 503, headers: noStore });
    }
    return NextResponse.json({ ok: true }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
