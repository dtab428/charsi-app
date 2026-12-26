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
 *
 * Merge note (slice 16 onto main): the funnel carries the drop-claim
 * path (slice 13), product-type naming (slice 14), coupons
 * (slice 15), and the seller loop (slice 17) — the web route passes
 * their inputs through (dropClaimId, couponCode) and surfaces
 * sellerNotified / discountCents. Referrals are NOT passed through:
 * attribution happens at sign-up, not at checkout (spec §16.3).
 *
 * Cart checkout (Dec 25): the body may carry `listingIds` instead of
 * `listingId` — several listings from ONE seller, paid in one
 * session. The funnel enforces the single seller and creates one
 * order per listing; a mixed-seller cart checks out one seller group
 * at a time from the cart page.
 */
export async function POST(request: Request) {
  const checked = await guardWrite(request, "checkout");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  const listingId = typeof input?.listingId === "string" ? input.listingId : "";
  const listingIds = Array.isArray(input?.listingIds)
    ? input.listingIds.filter((entry): entry is string => typeof entry === "string" && entry.length > 0).slice(0, 20)
    : [];
  if (!listingId && listingIds.length === 0) return Response.json({ error: "Pick a listing first." }, { status: 400 });
  const dropClaimId = typeof input?.dropClaimId === "string" ? input.dropClaimId : undefined;
  const couponCode = typeof input?.couponCode === "string" ? input.couponCode : undefined;
  try {
    const result = await createCheckoutSession({
      listingId: listingId || listingIds[0],
      listingIds: listingIds.length > 0 ? listingIds : undefined,
      buyerId: checked.user.id,
      buyerName: checked.user.name,
      origin: appOrigin(request),
      dropClaimId,
      couponCode,
    });
    if (!result.ok) {
      return Response.json(
        {
          error: result.error,
          ...(result.unconfigured ? { unconfigured: true } : {}),
          ...(result.sellerNotified !== undefined ? { sellerNotified: result.sellerNotified } : {}),
        },
        { status: result.status },
      );
    }
    return Response.json(
      {
        url: result.url,
        orderId: result.orderId,
        ...(result.orderIds ? { orderIds: result.orderIds } : {}),
        testMode: result.testMode,
        ...(result.discountCents ? { discountCents: result.discountCents, couponCode: result.couponCode } : {}),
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
