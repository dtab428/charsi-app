import { DatabaseUnavailableError } from "@/lib/db";
import { dbErrorResponse, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { appOrigin } from "@/lib/session";
import { createCheckoutSession } from "@/lib/checkout";

/**
 * Real checkout for one listing (design Q1/Q3/Q5). Runs the single
 * checkout funnel in src/lib/checkout — the same funnel the Buy button
 * embed links into and the public REST API calls — so the web, the
 * embed, and the API can never drift apart. See that module for the
 * flow: Stripe Checkout Session on the seller's Connect account
 * (destination charge, fee as application_fee_amount), a one-hour
 * soft reservation, and an unpaid order the webhook flips to paid.
 */
export async function POST(request: Request) {
  const checked = await guardWrite(request, "checkout");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  const listingId = typeof input?.listingId === "string" ? input.listingId : "";
  if (!listingId) return Response.json({ error: "Pick a listing first." }, { status: 400 });
  try {
    const result = await createCheckoutSession({
      listingId,
      buyerId: checked.user.id,
      buyerName: checked.user.name,
      origin: appOrigin(request),
    });
    if (!result.ok) {
      return Response.json({ error: result.error, ...(result.unconfigured ? { unconfigured: true } : {}) }, { status: result.status });
    }
    return Response.json(
      {
        url: result.url,
        orderId: result.orderId,
        testMode: result.testMode,
        note: result.testMode
          ? "Test mode — no real money moves. The order appears in Order history once the webhook confirms payment."
          : "The order appears in Order history once the payment is confirmed.",
      },
      { headers: noStore },
    );
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return dbErrorResponse(error);
    return Response.json({ error: "Checkout couldn’t start." }, { status: 503 });
  }
}
